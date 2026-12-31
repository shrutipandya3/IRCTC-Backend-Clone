import { asyncHandler } from '../utils/asyncHandler.js';
import { BadRequestError } from '../utils/error.js';
import * as stationService from '../services/station.service.js';

export const createStation = asyncHandler(async (req, res) => {
    // 1. Extract name, code, city, and state from req.body
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const city = typeof req.body?.city === 'string' ? req.body.city.trim() : '';
    const state = typeof req.body?.state === 'string' ? req.body.state.trim() : '';

    // 2. All fields are required; if any are missing, throw BadRequestError
    const fields = { name, code, city, state };
    const missing = Object.keys(fields).filter((key) => !fields[key]);
    if (missing.length > 0) {
        throw new BadRequestError(`Missing required fields: ${missing.join(', ')}`);
    }

    // 3. Call stationService.createStation with code, name, city, and state
    const station = await stationService.createStation({ code, name, city, state });

    // 4. Send created station object in response
    res.status(201).json({
        status: 'success',
        message: 'Station created successfully',
        data: station,
    });
});
