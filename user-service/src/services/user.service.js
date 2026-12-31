import { config } from '../config/config.js';
import logger from '../config/logger.js';
import { db } from '../config/prisma.js';
import { redis } from '../config/redis.js';
import { NotFoundError } from '../utils/error.js';

export const getProfile = async (userId) => {
    const userKey = `user:${userId}`;

    // 1. First check if user is present in Redis using user:${userId}
    const cachedUser = await redis.client.get(userKey);
    if (cachedUser) {
        // 2. If present in Redis, log and return the cached user
        logger.info(`User profile fetched from redis userId=${userId}`);
        return JSON.parse(cachedUser);
    }

    // 3. Else log cache miss and fetch from Postgres
    logger.info(`User is not in redis, fetching from postgres userId=${userId}`);

    // 4. Query user by userId without selecting the password field
    const user = await db.client.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            emailVerified: true,
            createdAt: true,
            updatedAt: true,
        },
    });

    // 5. If user does not exist in DB, throw NotFoundError
    if (!user) {
        throw new NotFoundError('User not found');
    }

    // 6. Store user in Redis so future profile requests hit cache
    await redis.client.set(userKey, JSON.stringify(user), {
        EX: config.jwt.refreshTokenExpSec,
    });
    logger.info(`User profile fetched from postgres and cached in redis userId=${userId}`);

    // 7. Return user profile (without password)
    return user;
};
