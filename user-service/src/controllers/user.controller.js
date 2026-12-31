import { asyncHandler } from '../utils/asyncHandler.js';
import { BadRequestError } from '../utils/error.js';
import * as userService from '../services/user.service.js';

export const getProfile = asyncHandler(async (req, res) => {
    // 1. Fetch userId from req.user.id set by requireAuth middleware
    const userId = req.user?.id;

    // 2. If userId is not found, throw BadRequestError
    if (!userId) {
        throw new BadRequestError('User id is missing');
    }

    // 3. Call userService.getProfile with userId
    const user = await userService.getProfile(userId);

    // 4. Return user profile in response
    res.status(200).json({
        status: 'success',
        message: 'User profile fetched successfully',
        data: user,
    });
});
