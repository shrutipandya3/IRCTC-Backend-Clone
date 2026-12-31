import { asyncHandler } from '../utils/asyncHandler.js';
import { BadRequestError } from '../utils/error.js';
import * as searchService from '../services/search.service.js';

export const searchTrains = asyncHandler(async (req, res) => {
    // 1. Extract from, to, and date from req.body
    const from = typeof req.body?.from === 'string' ? req.body.from.trim() : '';
    const to = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
    const date = typeof req.body?.date === 'string' ? req.body.date.trim() : '';

    // 2. If any required search parameter is missing, throw BadRequestError
    if (!from || !to || !date) {
        throw new BadRequestError('from, to, and date are required');
    }

    // 3. Call searchService.searchTrains with { from, to, date }
    const trains = await searchService.searchTrains({ from, to, date });

    // 4. Return matching trains in response
    res.status(200).json({
        status: 'success',
        message: 'Trains fetched successfully',
        data: trains,
    });
});

export const autoComplete = asyncHandler(async (req, res) => {
    // 1. Extract search text from req.query.query (fallback to req.query.q)
    const query =
        typeof req.query?.query === 'string'
            ? req.query.query.trim()
            : typeof req.query?.q === 'string'
              ? req.query.q.trim()
              : '';

    // 2. Call searchService.autoComplete to fetch matching stations
    const stations = await searchService.autoComplete(query);

    // 3. Return matched stations in response
    res.status(200).json({
        status: 'success',
        message: 'Stations fetched successfully',
        data: stations,
    });
});
