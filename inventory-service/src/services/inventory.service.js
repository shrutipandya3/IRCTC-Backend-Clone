import logger from '../config/logger.js';
import { db } from '../config/prisma.js';
import { AppError, BadRequestError, NotFoundError } from '../utils/error.js';
import inventoryProducer from '../kafka/producer/inventory.producer.js';

/**
 * Common helper to calculate seat availability for a schedule on a [fromSeq, toSeq) journey segment.
 * Pass `client: tx` when calling inside a Prisma $transaction so queries share the uncommitted transaction;
 * otherwise defaults to `db.client`.
 */
export const calculateSeatAvailability = async ({
    scheduleId,
    fromSeq,
    toSeq,
    client = db.client,
}) => {
    // 1. Validate scheduleId, fromSeq, and toSeq (all three are required, with fromSeq < toSeq)
    if (!scheduleId || fromSeq === undefined || fromSeq === null || toSeq === undefined || toSeq === null) {
        throw new BadRequestError('scheduleId, fromSeq, and toSeq are required to calculate seat availability');
    }

    const from = Number(fromSeq);
    const to = Number(toSeq);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from >= to) {
        throw new BadRequestError('fromSeq and toSeq must be integers with fromSeq < toSeq');
    }

    // 2. Fetch ScheduleInventory to get totalSeats and schedule status
    const schedule = await client.scheduleInventory.findUnique({
        where: { scheduleId },
    });
    if (!schedule) {
        throw new NotFoundError(`Schedule ${scheduleId} not found in inventory`);
    }

    // 3. Cancelled schedules have zero bookable seats
    if (schedule.status !== 'ACTIVE') {
        return {
            scheduleId,
            trainId: schedule.trainId,
            status: schedule.status,
            totalSeats: schedule.totalSeats,
            available: 0,
            locked: 0,
            booked: 0,
        };
    }

    // 4. Query overlapping active segments on [fromSeq, toSeq) (BOOKED, or LOCKED that has not expired)
    const now = new Date();
    const activeSegments = await client.seatSegment.findMany({
        where: {
            scheduleId,
            AND: [{ fromSeq: { lt: to } }, { toSeq: { gt: from } }],
            OR: [
                { status: 'BOOKED' },
                {
                    status: 'LOCKED',
                    OR: [{ lockExpiresAt: null }, { lockExpiresAt: { gt: now } }],
                },
            ],
        },
        select: { seatId: true, status: true },
    });

    // 5. Collapse multiple segments per seatId so each seat is counted once (BOOKED takes precedence over LOCKED)
    // (e.g., BOOKED on 1 → 2 and LOCKED on 2 → 3 when checking 1 → 3)
    const seatStateById = new Map();
    for (const seg of activeSegments) {
        const current = seatStateById.get(seg.seatId);
        if (seg.status === 'BOOKED' || !current) {
            seatStateById.set(seg.seatId, seg.status);
        }
    }

    let booked = 0;
    let locked = 0;
    for (const status of seatStateById.values()) {
        if (status === 'BOOKED') booked += 1;
        else if (status === 'LOCKED') locked += 1;
    }

    const available = Math.max(0, schedule.totalSeats - booked - locked);

    // 6. Return normalized availability counts
    return {
        scheduleId,
        trainId: schedule.trainId,
        status: schedule.status,
        totalSeats: schedule.totalSeats,
        available,
        locked,
        booked,
    };
};

export const initializeInventory = async (eventData) => {
    // 1. Normalize both nested admin-service payload ({ schedule, train, seats, routeStations })
    //    and flat payload ({ scheduleId, trainId, trainNumber, trainName, departureDate, seats, route })
    const scheduleObj = eventData?.schedule || eventData || {};
    const trainObj = eventData?.train || eventData || {};

    const scheduleId = eventData?.scheduleId ?? scheduleObj.id;
    const trainId = eventData?.trainId ?? trainObj.id ?? scheduleObj.trainId;
    const trainNumber = eventData?.trainNumber ?? trainObj.trainNumber;
    const trainName = eventData?.trainName ?? trainObj.trainName;
    const departureDate = eventData?.departureDate ?? scheduleObj.departureDate;
    const seats = Array.isArray(eventData?.seats) ? eventData.seats : [];
    const rawRoute = Array.isArray(eventData?.routeStations)
        ? eventData.routeStations
        : Array.isArray(eventData?.route)
          ? eventData.route
          : Array.isArray(eventData?.route?.routeStations)
            ? eventData.route.routeStations
            : [];

    // 2. Validate required schedule, train, date, and seats fields (non-retryable via BadRequestError)
    if (!scheduleId || !trainId || !trainNumber || !trainName || !departureDate || seats.length === 0) {
        throw new BadRequestError(
            'Invalid SCHEDULE_CREATED event: scheduleId, trainId, trainNumber, trainName, departureDate, and non-empty seats are required'
        );
    }

    const parsedDepartureDate = new Date(departureDate);
    if (isNaN(parsedDepartureDate.getTime())) {
        throw new BadRequestError(`Invalid departureDate in SCHEDULE_CREATED event: ${departureDate}`);
    }

    // 3. Fast path: skip redelivered events without opening a DB transaction
    //    (scheduleId @unique on ScheduleInventory is the real idempotency guard)
    const existing = await db.client.scheduleInventory.findUnique({
        where: { scheduleId },
    });
    if (existing) {
        logger.info(`Duplicate SCHEDULE_CREATED skipped: ${scheduleId}`);
        return existing;
    }

    const totalSeats = seats.length;

    // 4. Create ScheduleInventory, SeatInventory rows, and RouteStop rows atomically in one transaction
    let createdSchedule;
    try {
        createdSchedule = await db.client.$transaction(async (tx) => {
            // 4a. Create schedule inventory metadata (seat counts are now computed dynamically from SeatSegment)
            const schedule = await tx.scheduleInventory.create({
                data: {
                    scheduleId,
                    trainId,
                    trainNumber,
                    trainName,
                    departureDate: parsedDepartureDate,
                    totalSeats,
                    status: 'ACTIVE',
                },
            });

            // 4b. Bulk insert SeatInventory catalog rows (availability/locks live in SeatSegment)
            const seatData = seats.map((seat) => ({
                scheduleInventoryId: schedule.id,
                scheduleId,
                seatId: seat.seatId ?? seat.id,
                seatNumber: seat.seatNumber,
                seatType: seat.seatType,
                price: seat.price,
            }));

            await tx.seatInventory.createMany({ data: seatData });

            // 4c. Persist route topology (RouteStop) for segment overlap checks during booking
            if (rawRoute.length > 0) {
                const routeStopData = rawRoute.map((rs) => ({
                    scheduleId,
                    stationId: rs.stationId ?? rs.station?.id,
                    stationName: rs.stationName ?? rs.station?.name ?? '',
                    stationCode: rs.stationCode ?? rs.station?.code ?? '',
                    sequenceNumber: rs.sequenceNumber,
                }));

                await tx.routeStop.createMany({ data: routeStopData });
                logger.info(
                    `Persisted ${routeStopData.length} route stops for schedule ${scheduleId}`
                );
            }

            return schedule;
        });
    } catch (err) {
        // 5. Handle concurrent duplicate delivery cleanly if unique constraint P2002 triggers
        if (err?.code === 'P2002') {
            const nowExists = await db.client.scheduleInventory.findUnique({
                where: { scheduleId },
            });
            if (nowExists) {
                logger.info(`Duplicate SCHEDULE_CREATED (concurrent) skipped: ${scheduleId}`);
                return nowExists;
            }
        }
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `Failed to initialize inventory for schedule ${scheduleId}: ${err.message}`
        );
        throw new AppError(
            `Failed to initialize inventory for schedule ${scheduleId}: ${err.message}`,
            500
        );
    }

    // 6. Compute availability via shared helper (using full route seq bounds if available) and publish to Kafka
    const seqNumbers = rawRoute.map((rs) => Number(rs.sequenceNumber)).filter(Number.isInteger);
    const minSeq = seqNumbers.length >= 2 ? Math.min(...seqNumbers) : null;
    const maxSeq = seqNumbers.length >= 2 ? Math.max(...seqNumbers) : null;

    const availability =
        minSeq !== null && maxSeq !== null && minSeq < maxSeq
            ? await calculateSeatAvailability({ scheduleId, fromSeq: minSeq, toSeq: maxSeq })
            : { available: totalSeats, locked: 0, booked: 0 };

    await inventoryProducer.publishSeatAvailabilityUpdated({
        scheduleId,
        trainId,
        available: availability.available,
        locked: availability.locked,
        booked: availability.booked,
    });

    // 7. Log inventory initialization completion
    logger.info(`Inventory initialized for schedule ${scheduleId} with ${totalSeats} seats`);
    return createdSchedule;
};

export const cancelScheduleInventory = async (eventData) => {
    // 1. Extract scheduleId from nested (.data / .schedule) or flat event payload
    const data = eventData?.data || eventData || {};
    const scheduleObj = data.schedule || data;
    const scheduleId = data.scheduleId || scheduleObj.id;

    // 2. If scheduleId is missing, log a warning and return early
    if (!scheduleId) {
        logger.warn('Invalid SCHEDULE_CANCELLED event — missing scheduleId');
        return;
    }

    // 3. Look up the ScheduleInventory record in Postgres; if missing, warn and skip cancellation
    const schedule = await db.client.scheduleInventory.findUnique({
        where: { scheduleId },
    });
    if (!schedule) {
        logger.warn(`Schedule ${scheduleId} not found in inventory — skipping cancellation`);
        return;
    }

    // 4. Fast path: skip redelivered event if schedule is already marked CANCELLED
    if (schedule.status === 'CANCELLED') {
        logger.info(`Duplicate SCHEDULE_CANCELLED skipped: ${scheduleId}`);
        return;
    }

    // 5. Atomically claim and cancel schedule + any existing seat segments inside one DB transaction
    let cancelled;
    try {
        cancelled = await db.client.$transaction(async (tx) => {
            // 5a. Atomic claim: only one concurrent worker can flip status to CANCELLED;
            //     a losing worker matches 0 rows and returns false
            const result = await tx.scheduleInventory.updateMany({
                where: { scheduleId, status: { not: 'CANCELLED' } },
                data: {
                    status: 'CANCELLED',
                    version: { increment: 1 },
                },
            });

            if (result.count === 0) return false;

            // 5b. Mark all existing SeatSegment rows for this schedule as CANCELLED
            await tx.seatSegment.updateMany({
                where: { scheduleId },
                data: { status: 'CANCELLED' },
            });

            return true;
        });
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `Failed to cancel inventory for schedule ${scheduleId}: ${err.message}`
        );
        throw new AppError(
            `Failed to cancel inventory for schedule ${scheduleId}: ${err.message}`,
            500
        );
    }

    // 6. If another worker cancelled concurrently between check and transaction, skip duplicate publish
    if (!cancelled) {
        logger.info(`Duplicate SCHEDULE_CANCELLED (concurrent) skipped: ${scheduleId}`);
        return;
    }

    // 7. After DB commit succeeds, publish zeroed seat availability event via InventoryProducer
    await inventoryProducer.publishSeatAvailabilityUpdated({
        scheduleId,
        trainId: schedule.trainId,
        available: 0,
        locked: 0,
        booked: 0,
    });

    // 8. Log cancellation completion
    logger.info(`Inventory cancelled for schedule ${scheduleId}`);
};
