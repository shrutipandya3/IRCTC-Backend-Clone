import { UnauthorizedError } from '../utils/error.js';

// Reads the user id that the API gateway put in the x-user-id header
export const getUserContext = (req, res, next) => {
    const userId = req.headers['x-user-id'];
    if (!userId) {
        throw new UnauthorizedError('User context missing');
    }

    // Same shape as before, so controllers can keep using req.user.id
    req.user = { id: userId };
    next();
};
