import { verifyAccessToken } from '../utils/auth.js';
import { UnauthorizedError } from '../utils/error.js';


export const requireAuth = (req, res, next) => {
    // 1. Read accessToken strictly from HTTP-only cookies
    const accessToken = req.cookies?.accessToken;
    if (!accessToken) {
        throw new UnauthorizedError('Access token missing');
    }

    // 2. Verify accessToken and decode its payload
    const decoded = verifyAccessToken(accessToken);
    if (!decoded?.userId) {
        throw new UnauthorizedError('Invalid access token payload');
    }

    // 3. put userId in a header. createProxy copies req.headers, so this reaches user-service
    req.headers['x-user-id'] = String(decoded.userId);

    // 4. Continue to the protected route handler
    next();
};
