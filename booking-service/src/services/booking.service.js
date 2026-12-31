import { config } from '../config/config.js';
import logger from '../config/logger.js';
import { db } from '../config/prisma.js';
import { AppError, BadRequestError, ConflictError, NotFoundError } from '../utils/error.js';
import inventoryClient from '../clients/inventory.client.js';
import { acquireSeatLocks, releaseSeatLocks } from '../utils/seatLock.js';
import saga from '../saga/booking.saga.js';

// ─── Idempotency Helpers ─────────────────────────────────────────────────────

export const claimIdempotency = async (key) => {
    // 1. Try inserting an IN_PROGRESS idempotency marker before doing any booking work
    try {
        await db.client.idempotencyRecord.create({
            data: { eventKey: key, status: 'IN_PROGRESS' },
        });
        return { claimed: true };
    } catch (err) {
        // P2002 = unique violation on eventKey; any other DB error must bubble up
        if (err?.code !== 'P2002') throw err;
    }

    // 2. Look up the existing record to distinguish replay vs active request vs stale claim
    const existing = await db.client.idempotencyRecord.findUnique({
        where: { eventKey: key },
    });

    if (!existing) {
        // Raced against a release between our insert and our read — safe for client to retry
        throw new ConflictError('Request is already being processed. Please retry.');
    }

    // 3. Already COMPLETED -> return cached response immediately (idempotent replay)
    if (existing.status === 'COMPLETED') {
        logger.info(`Idempotent replay: ${key}`);
        return { replay: existing.response };
    }

    // 4. Still IN_PROGRESS -> check whether the owning process is still within TTL
    const claimAgeMs = Date.now() - new Date(existing.updatedAt).getTime();
    if (claimAgeMs < config.booking.idempotencyClaimTtlMs) {
        throw new ConflictError(
            'A request with this idempotencyKey is already in progress. Please retry shortly.'
        );
    }

    // 5. Abandoned claim (TTL expired): atomically take over using CAS on updatedAt so two workers cannot both win
    const takeover = await db.client.idempotencyRecord.updateMany({
        where: { eventKey: key, status: 'IN_PROGRESS', updatedAt: existing.updatedAt },
        data: { status: 'IN_PROGRESS', processedAt: new Date() },
    });

    if (takeover.count === 0) {
        throw new ConflictError(
            'A request with this idempotencyKey is already in progress. Please retry shortly.'
        );
    }

    logger.warn(`Took over abandoned idempotency claim: ${key} claimAgeMs=${claimAgeMs}`);
    return { claimed: true };
};

export const completeIdempotency = async (key, response) => {
    // Store final response and flip status to COMPLETED so future retries replay safely
    await db.client.idempotencyRecord.update({
        where: { eventKey: key },
        data: {
            status: 'COMPLETED',
            response,
            processedAt: new Date(),
        },
    });
};

export const releaseIdempotency = async (key) => {
    // Remove IN_PROGRESS marker on failure so the user can retry with the same idempotencyKey
    try {
        await db.client.idempotencyRecord.deleteMany({
            where: { eventKey: key, status: 'IN_PROGRESS' },
        });
    } catch (err) {
        // Non-fatal: abandoned claims expire automatically after config.booking.idempotencyClaimTtlMs
        logger.warn(`Failed to release idempotency claim ${key} error=${err.message}`);
    }
};

// ─── Create Booking ──────────────────────────────────────────────────────────

export const createBooking = async (
    userId,
    scheduleId,
    seatIds,
    passengers,
    idempotencyKey,
    fromStationId,
    toStationId,
    fromSeq,
    toSeq
) => {
    // 1. Validate required user, schedule, seats, passengers, idempotencyKey, and segment fields
    if (!userId) {
        throw new BadRequestError('userId is required');
    }
    if (!scheduleId || !Array.isArray(seatIds) || seatIds.length === 0) {
        throw new BadRequestError('scheduleId and seatIds (non-empty array) are required');
    }
    if (new Set(seatIds).size !== seatIds.length) {
        throw new BadRequestError('Duplicate seatIds are not allowed in a booking');
    }
    if (!Array.isArray(passengers) || passengers.length === 0) {
        throw new BadRequestError('passengers (non-empty array) are required');
    }
    if (seatIds.length !== passengers.length) {
        throw new BadRequestError('Number of seats must match number of passengers');
    }
    if (!idempotencyKey) {
        throw new BadRequestError('idempotencyKey is required');
    }

    // Schema requires non-null segment bounds (full journey = first stop -> last stop)
    const parsedFromSeq = Number(fromSeq);
    const parsedToSeq = Number(toSeq);
    if (
        !fromStationId ||
        !toStationId ||
        !Number.isInteger(parsedFromSeq) ||
        !Number.isInteger(parsedToSeq)
    ) {
        throw new BadRequestError(
            'fromStationId, toStationId, fromSeq, and toSeq are required'
        );
    }
    if (parsedFromSeq >= parsedToSeq) {
        throw new BadRequestError('fromStation must come before toStation in route');
    }

    // 2. Claim the idempotency key BEFORE doing any downstream work to block concurrent duplicates
    const idempotencyEventKey = `booking:${idempotencyKey}`;
    const claim = await claimIdempotency(idempotencyEventKey);
    if (claim.replay) return claim.replay;

    // From here on, every failure path must compensate/release locks and free the idempotency claim
    const sortedSeatIds = [...seatIds].sort(); // sorted order prevents deadlocks in distributed locks
    let booking;
    let lockValue = null;

    try {
        // 3. Fetch schedule availability and segment-aware seat status from inventory-service
        const availability = await inventoryClient.getAvailability(scheduleId);
        if (availability.status !== 'ACTIVE') {
            throw new BadRequestError('Schedule is not active');
        }

        // Prevent booking trains that have already departed
        if (new Date(availability.departureDate) < new Date()) {
            throw new BadRequestError('Cannot book a train that has already departed');
        }

        const seatData = await inventoryClient.getSeats(scheduleId, {
            fromSeq: parsedFromSeq,
            toSeq: parsedToSeq,
        });
        const seatMap = new Map(seatData.seats.map((s) => [s.seatId, s]));

        // Verify all requested seats exist and are available for this [fromSeq, toSeq) segment
        const bookingSeats = [];
        let totalAmount = 0;
        for (const seatId of seatIds) {
            const seat = seatMap.get(seatId);
            if (!seat) {
                throw new NotFoundError(`Seat ${seatId} not found in schedule`);
            }
            const isAvailable =
                seat.segmentStatus !== undefined
                    ? seat.segmentStatus === 'AVAILABLE'
                    : seat.status === 'AVAILABLE';
            if (!isAvailable) {
                throw new ConflictError(
                    `Seat #${seat.seatNumber} is not available for this segment`
                );
            }
            bookingSeats.push(seat);
            totalAmount += seat.price;
        }

        // 4. Acquire segment-aware Redis distributed locks before creating the DB booking
        const lockResult = await acquireSeatLocks(
            scheduleId,
            sortedSeatIds,
            `pre-${Date.now()}`, // temporary owner ID before booking row is created
            config.booking.bookingTtlSeconds,
            parsedFromSeq,
            parsedToSeq
        );

        if (!lockResult.acquired) {
            throw new ConflictError(
                'One or more seats are being booked by another user. Please try again.'
            );
        }
        lockValue = lockResult.lockValue;

        // 5. Create PENDING booking + BookingSeat + Passenger rows in Postgres
        const lockExpiresAt = new Date(
            Date.now() + config.booking.bookingTtlSeconds * 1000
        );

        booking = await db.client.booking.create({
            data: {
                userId,
                scheduleId,
                trainId: availability.trainId,
                trainNumber: availability.trainNumber,
                trainName: availability.trainName,
                departureDate: new Date(availability.departureDate),
                fromStationId,
                toStationId,
                fromSeq: parsedFromSeq,
                toSeq: parsedToSeq,
                status: 'PENDING',
                totalAmount,
                seatCount: seatIds.length,
                idempotencyKey,
                lockExpiresAt,
                seats: {
                    create: bookingSeats.map((seat) => ({
                        seatId: seat.seatId,
                        seatNumber: seat.seatNumber,
                        seatType: seat.seatType,
                        price: seat.price,
                    })),
                },
                passengers: {
                    create: passengers.map((p, index) => ({
                        name: p.name,
                        age: Number(p.age),
                        gender: p.gender,
                        seatId: seatIds[index] || null, // preserve original order for passenger-seat assignment
                    })),
                },
            },
            include: { seats: true, passengers: true },
        });

        // 6. Execute saga Step 1: Hold seats in inventory-service
        await saga.executeHoldSeats(
            booking,
            sortedSeatIds,
            config.booking.lockTtlSeconds,
            parsedFromSeq,
            parsedToSeq
        );

        // 7. Execute saga Step 2: Create payment order and reload booking state
        const paymentOrder = await saga.executeCreatePayment(booking);

        booking = await db.client.booking.findUnique({
            where: { id: booking.id },
            include: { seats: true, passengers: true },
        });

        // 8. Build client response and mark idempotency record COMPLETED
        const response = {
            bookingId: booking.id,
            status: booking.status,
            totalAmount: booking.totalAmount,
            lockExpiresAt: booking.lockExpiresAt,
            seats: booking.seats.map((s) => ({
                seatId: s.seatId,
                seatNumber: s.seatNumber,
                seatType: s.seatType,
                price: s.price,
            })),
            passengers: booking.passengers.map((p) => ({
                name: p.name,
                age: p.age,
                gender: p.gender,
            })),
            paymentOrder: {
                paymentOrderId: paymentOrder.paymentOrderId,
                gatewayOrderId: paymentOrder.gatewayOrderId,
                amount: paymentOrder.amount,
                currency: paymentOrder.currency,
                keyId: paymentOrder.keyId,
            },
        };

        await completeIdempotency(idempotencyEventKey, response);
        return response;
    } catch (err) {
        // 9. Compensate created saga steps, release Redis locks, and free idempotency claim on failure
        const errorMessage = err.response?.data?.message || err.message;
        logger.error(`Booking creation failed for user ${userId}: ${errorMessage}`);

        // Only compensate downstream saga steps if the DB booking record was actually created
        if (booking) {
            await saga.compensateAll(booking, sortedSeatIds);
            await db.client.booking.update({
                where: { id: booking.id },
                data: {
                    status: 'FAILED',
                    failureReason: errorMessage,
                },
            });
        }

        // Release segment-aware Redis locks (no-op if locks were never acquired)
        await releaseSeatLocks(
            scheduleId,
            sortedSeatIds,
            lockValue,
            parsedFromSeq,
            parsedToSeq
        );

        // Allow client to retry legitimately with the same idempotencyKey
        await releaseIdempotency(idempotencyEventKey);

        if (err instanceof AppError) {
            throw err;
        }
        throw new AppError(errorMessage || 'Booking creation failed', err.response?.status || 500);
    }
};
