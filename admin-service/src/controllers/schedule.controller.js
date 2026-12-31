import { asyncHandler } from '../utils/asyncHandler.js';
import { BadRequestError } from '../utils/error.js';
import * as scheduleService from '../services/schedule.service.js';

export const createSchedule = asyncHandler(async (req, res) => {
    // 1. Extract trainId and departureDate from req.body
    const trainId = typeof req.body?.trainId === 'string' ? req.body.trainId.trim() : '';
    const departureDate =
        typeof req.body?.departureDate === 'string' ? req.body.departureDate.trim() : '';

    // 2. If either trainId or departureDate is missing, throw BadRequestError
    if (!trainId || !departureDate) {
        throw new BadRequestError('trainId and departureDate are required');
    }

    // 3. Call scheduleService.createSchedule with trainId and departureDate
    const schedule = await scheduleService.createSchedule({ trainId, departureDate });

    // 4. Return the created schedule in response
    res.status(201).json({
        status: 'success',
        message: 'Schedule created successfully',
        data: schedule,
    });
});

export const cancelSchedule = asyncHandler(async (req, res) => {
    // 1. Extract scheduleId from req.params; if missing, throw BadRequestError
    const scheduleId =
        typeof req.params?.scheduleId === 'string' ? req.params.scheduleId.trim() : '';
    if (!scheduleId) {
        throw new BadRequestError('scheduleId is required');
    }

    // 2. Call scheduleService.cancelSchedule with scheduleId
    const schedule = await scheduleService.cancelSchedule(scheduleId);

    // 3. Return the cancelled schedule in response
    res.status(200).json({
        status: 'success',
        message: 'Schedule cancelled successfully',
        data: schedule,
    });
});
