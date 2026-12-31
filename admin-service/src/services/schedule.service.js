import logger from '../config/logger.js';
import { db } from '../config/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/error.js';
import adminProducer from '../kafka/producer/admin.producer.js';

// Helper: parse departureDate into a UTC midnight Date so Postgres @db.Date never shifts days across timezones
const parseUtcDateOnly = (rawDate) => {
    const trimmed = typeof rawDate === 'string' ? rawDate.trim() : '';
    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);

    if (dateOnlyMatch) {
        const year = Number(dateOnlyMatch[1]);
        const month = Number(dateOnlyMatch[2]);
        const day = Number(dateOnlyMatch[3]);
        const parsedDate = new Date(Date.UTC(year, month - 1, day));

        // Guard against calendar rollovers like 2026-02-31 becoming March 3
        if (
            parsedDate.getUTCFullYear() !== year ||
            parsedDate.getUTCMonth() !== month - 1 ||
            parsedDate.getUTCDate() !== day
        ) {
            return new Date(NaN);
        }
        return parsedDate;
    }

    const candidate = new Date(rawDate);
    if (isNaN(candidate.getTime())) {
        return new Date(NaN);
    }

    return new Date(
        Date.UTC(candidate.getUTCFullYear(), candidate.getUTCMonth(), candidate.getUTCDate())
    );
};

export const createSchedule = async (data) => {
    // 1. Extract trainId and departureDate from data
    const { trainId, departureDate } = data;
    const normalizedTrainId = String(trainId).trim();

    // 2. Fetch train from Postgres with prisma.train.findUnique including seats, route, and routeStations
    const train = await db.client.train.findUnique({
        where: { id: normalizedTrainId },
        include: {
            seats: {
                orderBy: { seatNumber: 'asc' },
            },
            route: {
                include: {
                    routeStations: {
                        orderBy: { sequenceNumber: 'asc' },
                        include: { station: true },
                    },
                },
            },
        },
    });

    // 3. If train is not present, throw NotFoundError
    if (!train) {
        throw new NotFoundError(`Train not found with id ${normalizedTrainId}`);
    }

    // 4. If train has no seats (seats.length === 0), throw BadRequestError
    if (!train.seats || train.seats.length === 0) {
        throw new BadRequestError('Train must have at least one seat before creating a schedule');
    }

    // 5. If train has no route (!train.route), throw BadRequestError
    if (!train.route) {
        throw new BadRequestError('Train must have a route before creating a schedule');
    }

    // 6. Parse departureDate; if invalid (isNaN(parsedDate.getTime())), throw BadRequestError
    const parsedDate = parseUtcDateOnly(departureDate);
    if (isNaN(parsedDate.getTime())) {
        throw new BadRequestError('Invalid departureDate. Expected format: YYYY-MM-DD');
    }

    // 7. Reject past departureDate values (compare against today's UTC date)
    const now = new Date();
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    if (parsedDate < todayUtc) {
        throw new BadRequestError('departureDate cannot be in the past');
    }

    // 8. Check Schedule table to see if a schedule already exists for this train and departureDate; if yes, throw ConflictError
    const existingSchedule = await db.client.schedule.findUnique({
        where: {
            trainId_departureDate: {
                trainId: normalizedTrainId,
                departureDate: parsedDate,
            },
        },
    });
    if (existingSchedule) {
        throw new ConflictError(
            `Schedule already exists for train ${normalizedTrainId} on ${parsedDate.toISOString().slice(0, 10)}`
        );
    }

    // 9. Create schedule in Postgres using prisma.schedule.create
    let schedule;
    try {
        schedule = await db.client.schedule.create({
            data: {
                trainId: normalizedTrainId,
                departureDate: parsedDate,
            },
        });
    } catch (err) {
        if (err?.code === 'P2002') {
            throw new ConflictError(
                `Schedule already exists for train ${normalizedTrainId} on ${parsedDate.toISOString().slice(0, 10)}`
            );
        }
        throw err;
    }

    // 10. Log schedule creation
    logger.info(
        `Schedule created id=${schedule.id} trainId=${schedule.trainId} departureDate=${parsedDate.toISOString().slice(0, 10)}`
    );

    // 11. Build eventPayload containing all train, seat, route, schedule, and routeStations data
    const { seats, route, ...trainDetails } = train;
    const { routeStations, ...routeDetails } = route;
    const eventPayload = {
        schedule,
        train: trainDetails,
        seats,
        route: routeDetails,
        routeStations,
    };

    // 12. Publish SCHEDULE_CREATED event in Kafka via adminProducer.publishScheduleCreated
    await adminProducer.publishScheduleCreated(eventPayload);

    // 13. Return the created schedule
    return schedule;
};

export const cancelSchedule = async (scheduleId) => {
    // 1. Normalize scheduleId before querying Postgres
    const normalizedScheduleId = String(scheduleId).trim();

    // 2. Check if schedule exists in Postgres; if not, throw NotFoundError
    const existingSchedule = await db.client.schedule.findUnique({
        where: { id: normalizedScheduleId },
    });
    if (!existingSchedule) {
        throw new NotFoundError(`Schedule not found with id ${normalizedScheduleId}`);
    }

    // 3. If schedule is already cancelled, throw ConflictError
    if (existingSchedule.status === 'CANCELLED') {
        throw new ConflictError(`Schedule ${normalizedScheduleId} is already cancelled`);
    }

    // 4. Update schedule status to CANCELLED in Postgres
    const cancelledSchedule = await db.client.schedule.update({
        where: { id: normalizedScheduleId },
        data: { status: 'CANCELLED' },
    });

    // 5. Log schedule cancellation
    logger.info(
        `Schedule cancelled id=${cancelledSchedule.id} trainId=${cancelledSchedule.trainId}`
    );

    // 6. Publish SCHEDULE_CANCELLED event in Kafka via adminProducer.publishScheduleCancelled
    await adminProducer.publishScheduleCancelled(cancelledSchedule);

    // 7. Return the cancelled schedule
    return cancelledSchedule;
};
