import { asyncHandler } from '../utils/asyncHandler.js';
import { BadRequestError } from '../utils/error.js';
import * as trainService from '../services/train.service.js';

const VALID_SEAT_TYPES = new Set(['LOWER', 'MIDDLE', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER']);

export const createTrain = asyncHandler(async (req, res) => {
    // 1. Extract trainNumber, trainName, coachName, and seats from req.body
    const trainNumber =
        typeof req.body?.trainNumber === 'string' ? req.body.trainNumber.trim() : '';
    const trainName = typeof req.body?.trainName === 'string' ? req.body.trainName.trim() : '';
    const coachName = typeof req.body?.coachName === 'string' ? req.body.coachName.trim() : '';
    const seats = req.body?.seats;

    // 2. All fields are required; if any are missing or invalid, throw BadRequestError
    const fields = { trainNumber, trainName, coachName, seats };
    const missing = Object.keys(fields).filter((key) => !fields[key]);
    if (missing.length > 0 || !Array.isArray(seats)) {
        throw new BadRequestError(
            missing.length > 0
                ? `Missing required fields: ${missing.join(', ')}`
                : 'seats must be a non-empty array'
        );
    }

    // 3. Seats array cannot be empty
    if (seats.length === 0) {
        throw new BadRequestError('At least one seat is required');
    }

    // 4. Validate each seat item (seatNumber, seatType, price) before calling service
    for (let i = 0; i < seats.length; i++) {
        const seat = seats[i];
        const seatNumber = Number(seat?.seatNumber);
        const price = Number(seat?.price);

        if (!Number.isInteger(seatNumber) || seatNumber <= 0) {
            throw new BadRequestError(`seats[${i}].seatNumber must be a positive integer`);
        }
        if (!VALID_SEAT_TYPES.has(seat?.seatType)) {
            throw new BadRequestError(
                `seats[${i}].seatType must be one of: ${[...VALID_SEAT_TYPES].join(', ')}`
            );
        }
        if (!Number.isFinite(price) || price < 0) {
            throw new BadRequestError(`seats[${i}].price must be a non-negative number`);
        }
    }

    // 5. Call trainService.createTrain with trainNumber, trainName, coachName, and seats
    const train = await trainService.createTrain({
        trainNumber,
        trainName,
        coachName,
        seats,
    });

    // 6. Return the created train in response
    res.status(201).json({
        status: 'success',
        message: 'Train created successfully',
        data: train,
    });
});

export const createRoute = asyncHandler(async (req, res) => {
    // 1. Extract trainId and stations from req.body
    const trainId = typeof req.body?.trainId === 'string' ? req.body.trainId.trim() : '';
    const stations = req.body?.stations;

    // 2. If trainId or stations is missing (or stations is not an array), throw BadRequestError
    if (!trainId || !Array.isArray(stations)) {
        throw new BadRequestError('trainId and stations array are required');
    }

    // 3. A route must connect at least 2 stations
    if (stations.length < 2) {
        throw new BadRequestError('At least 2 stations are required to create a route');
    }

    // 4. Validate each station stop item (stationId, sequenceNumber, optional distanceFromOrigin)
    for (let i = 0; i < stations.length; i++) {
        const stop = stations[i];
        const stationId = typeof stop?.stationId === 'string' ? stop.stationId.trim() : '';
        const sequenceNumber = Number(stop?.sequenceNumber);

        if (!stationId) {
            throw new BadRequestError(`stations[${i}].stationId is required`);
        }
        if (!Number.isInteger(sequenceNumber) || sequenceNumber <= 0) {
            throw new BadRequestError(`stations[${i}].sequenceNumber must be a positive integer`);
        }
        if (stop?.distanceFromOrigin !== undefined) {
            const distance = Number(stop.distanceFromOrigin);
            if (!Number.isFinite(distance) || distance < 0) {
                throw new BadRequestError(
                    `stations[${i}].distanceFromOrigin must be a non-negative number`
                );
            }
        }
    }

    // 5. Call trainService.createRoute with trainId and stations
    const route = await trainService.createRoute({ trainId, stations });

    // 6. Return { status, message, data: route } in response
    res.status(201).json({
        status: 'success',
        message: 'Route created successfully',
        data: route,
    });
});

export const getTrainById = asyncHandler(async (req, res) => {
    // 1. Extract trainId from req.params; if not present, throw BadRequestError
    const trainId = typeof req.params?.trainId === 'string' ? req.params.trainId.trim() : '';
    if (!trainId) {
        throw new BadRequestError('trainId is required');
    }

    // 2. Call trainService.getTrainById with trainId
    const train = await trainService.getTrainById(trainId);

    // 3. Return train in response
    res.status(200).json({
        status: 'success',
        message: 'Train fetched successfully',
        data: train,
    });
});
