import logger from '../config/logger.js';
import { db } from '../config/prisma.js';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/error.js';
import adminProducer from '../kafka/producer/admin.producer.js';

export const createTrain = async (data) => {
    // 1. Extract trainNumber, trainName, coachName, and seats from data
    const { trainNumber, trainName, coachName, seats } = data;
    const normalizedTrainNumber = String(trainNumber).trim().toUpperCase();
    const normalizedTrainName = String(trainName).trim();
    const normalizedCoachName = String(coachName).trim();

    // 2. Check in DB if a train already exists with this trainNumber; if yes, throw ConflictError
    const existingTrain = await db.client.train.findUnique({
        where: { trainNumber: normalizedTrainNumber },
    });
    if (existingTrain) {
        throw new ConflictError(`Train already exists with train number ${normalizedTrainNumber}`);
    }

    // 3. Seat numbers cannot be duplicate: compare seatNumbers.length with new Set(seatNumbers).size
    const seatNumbers = seats.map((seat) => Number(seat.seatNumber));
    if (seatNumbers.length !== new Set(seatNumbers).size) {
        throw new BadRequestError('Duplicate seat numbers are not allowed');
    }

    // 4. Prepare seat rows sorted in ascending order by seatNumber
    const sortedSeats = [...seats]
        .map((seat) => ({
            seatNumber: Number(seat.seatNumber),
            seatType: seat.seatType,
            price: Number(seat.price),
        }))
        .sort((a, b) => a.seatNumber - b.seatNumber);

    // 5. Create train and its seats in Postgres (returning seats ordered by seatNumber asc)
    let train;
    try {
        train = await db.client.train.create({
            data: {
                trainNumber: normalizedTrainNumber,
                trainName: normalizedTrainName,
                coachName: normalizedCoachName,
                totalSeats: sortedSeats.length,
                seats: {
                    create: sortedSeats,
                },
            },
            include: {
                seats: {
                    orderBy: { seatNumber: 'asc' },
                },
            },
        });
    } catch (err) {
        if (err?.code === 'P2002') {
            throw new ConflictError(`Train already exists with train number ${normalizedTrainNumber}`);
        }
        throw err;
    }

    // 6. Log that the train was created
    logger.info(
        `Train created id=${train.id} trainNumber=${train.trainNumber} totalSeats=${train.totalSeats}`
    );

    // 7. Publish TRAIN_CREATED event to Kafka via adminProducer
    await adminProducer.publishTrainCreated(train);

    // 8. Return the created train (with seats in ascending seatNumber order)
    return train;
};

export const createRoute = async (data) => {
    // 1. Extract trainId and stations from data
    const { trainId, stations } = data;
    const normalizedTrainId = String(trainId).trim();

    // 2. Check if train exists from trainId (also fetch seats for Kafka event); if not, throw NotFoundError
    const trainWithSeats = await db.client.train.findUnique({
        where: { id: normalizedTrainId },
        include: {
            seats: {
                orderBy: { seatNumber: 'asc' },
            },
        },
    });
    if (!trainWithSeats) {
        throw new NotFoundError(`Train not found with id ${normalizedTrainId}`);
    }

    // 3. Check if this train's route already exists in Route table; if yes, throw ConflictError
    const existingRoute = await db.client.route.findUnique({
        where: { trainId: normalizedTrainId },
    });
    if (existingRoute) {
        throw new ConflictError(`Route already exists for train ${normalizedTrainId}`);
    }

    // 4. Collect stationIds and reject duplicate stationIds within the same route
    const stationIds = stations.map((s) => String(s.stationId).trim());
    if (new Set(stationIds).size !== stationIds.length) {
        throw new BadRequestError('Duplicate stations are not allowed in a route');
    }

    // 5. Check if all these stations exist in Postgres; if existingStations.length !== stationIds.length, throw BadRequestError
    const existingStations = await db.client.station.findMany({
        where: { id: { in: stationIds } },
        select: { id: true },
    });
    if (existingStations.length !== stationIds.length) {
        throw new BadRequestError('One or more stations do not exist');
    }

    // 6. Arrange stations based on sequenceNumber ascending
    const sortedStations = [...stations]
        .map((s) => ({
            stationId: String(s.stationId).trim(),
            sequenceNumber: Number(s.sequenceNumber),
            arrivalTime: s.arrivalTime ?? null,
            departureTime: s.departureTime ?? null,
            distanceFromOrigin:
                s.distanceFromOrigin !== undefined ? Number(s.distanceFromOrigin) : 0,
        }))
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber);

    // 7. Loop to verify sequence numbers are continuous and start from 1 (1, 2, 3, ...); if not, throw BadRequestError
    for (let i = 0; i < sortedStations.length; i++) {
        if (sortedStations[i].sequenceNumber !== i + 1) {
            throw new BadRequestError(
                'Station sequence numbers must be continuous and start from 1'
            );
        }
    }

    // 8. Create route and its ordered routeStations in Postgres
    let route;
    try {
        route = await db.client.route.create({
            data: {
                trainId: normalizedTrainId,
                routeStations: {
                    create: sortedStations,
                },
            },
            include: {
                routeStations: {
                    orderBy: { sequenceNumber: 'asc' },
                    include: { station: true },
                },
            },
        });
    } catch (err) {
        if (err?.code === 'P2002') {
            throw new ConflictError(`Route already exists for train ${normalizedTrainId}`);
        }
        throw err;
    }

    // 9. Log route creation
    logger.info(
        `Route created id=${route.id} trainId=${route.trainId} stops=${route.routeStations.length}`
    );

    // 10. Publish ROUTE_CREATED event in Kafka with both route and trainWithSeats data
    await adminProducer.publishRouteCreated(route, trainWithSeats);

    // 11. Return the created route
    return route;
};

export const getTrainById = async (trainId) => {
    // 1. Normalize trainId before querying Postgres
    const normalizedTrainId = String(trainId).trim();

    // 2. Query Postgres with prisma.train.findUnique (including ordered seats and route stations)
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

    // 3. If train does not exist, throw NotFoundError
    if (!train) {
        throw new NotFoundError(`Train not found with id ${normalizedTrainId}`);
    }

    // 4. Return train
    return train;
};
