import { describe, test, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { config } from '../config/config.js';
import { redis } from '../config/redis.js';
import { db } from '../config/prisma.js';
import logger from '../config/logger.js';

// ---------------------------------------------------------------
// MOCKS (so the test never touches the real Postgres database)
// ---------------------------------------------------------------
// Replace Prisma user lookup so we can control DB responses and count DB queries
vi.mock('../config/prisma.js', () => ({
    db: {
        client: {
            user: {
                findUnique: vi.fn(),
            },
        },
    },
}));

// ---------------------------------------------------------------
// TEST DATA
// ---------------------------------------------------------------
const USER_ID = '33333333-3333-4333-8333-333333333333';
const USER_CACHE_KEY = `user:${USER_ID}`;

const mockUser = {
    id: USER_ID,
    firstName: 'Profile',
    lastName: 'Tester',
    email: 'profile.tester@example.com',
    emailVerified: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
};

// This test uses REAL Redis (make sure Redis is running)
beforeAll(async () => {
    // 1. Connect to Redis (user-service now receives x-user-id directly from api-gateway)
    await redis.connect();
});

afterAll(async () => {
    await redis.disconnect();
});

// Start every test with no cached user in Redis and a fresh Prisma mock
beforeEach(async () => {
    await redis.client.del(USER_CACHE_KEY);
    db.client.user.findUnique.mockResolvedValue(mockUser);
});

// Clean up cached user key and reset mock/spy history after each test
afterEach(async () => {
    await redis.client.del(USER_CACHE_KEY);
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

describe('GET /user/get-profile', () => {
    test('fetches from DB and caches in Redis when missing, then serves from Redis on next request', async () => {
        // 1. Spy on logger.info so we can verify cache-miss and cache-hit logs
        const loggerInfoSpy = vi.spyOn(logger, 'info');

        // 2. Confirm Redis does NOT have the user cached yet
        expect(await redis.client.get(USER_CACHE_KEY)).toBeNull();

        // 3. First request: pass x-user-id header (set by api-gateway requireAuth; user not in Redis -> hits DB)
        const firstRes = await request(app)
            .get('/user/get-profile')
            .set('x-user-id', USER_ID);

        // 4. Verify 200 response with user profile (and no password field)
        expect(firstRes.status).toBe(200);
        expect(firstRes.body.status).toBe('success');
        expect(firstRes.body.message).toBe('User profile fetched successfully');
        expect(firstRes.body.data).toEqual(mockUser);
        expect(firstRes.body.data.password).toBeUndefined();

        // 5. Verify Prisma was queried once using USER_ID without selecting password
        expect(db.client.user.findUnique).toHaveBeenCalledTimes(1);
        expect(db.client.user.findUnique).toHaveBeenCalledWith({
            where: { id: USER_ID },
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
        expect(loggerInfoSpy).toHaveBeenCalledWith(
            `User is not in redis, fetching from postgres userId=${USER_ID}`
        );
        expect(loggerInfoSpy).toHaveBeenCalledWith(
            `User profile fetched from postgres and cached in redis userId=${USER_ID}`
        );

        // 6. Verify user profile is now stored in Redis under user:<userId> with valid TTL
        const cachedRaw = await redis.client.get(USER_CACHE_KEY);
        expect(cachedRaw).not.toBeNull();
        expect(JSON.parse(cachedRaw)).toEqual(mockUser);

        const ttl = await redis.client.ttl(USER_CACHE_KEY);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(config.jwt.refreshTokenExpSec);

        // 7. Reset mock call counts before second request (keep Redis populated)
        db.client.user.findUnique.mockClear();
        loggerInfoSpy.mockClear();

        // 8. Second request: user IS now stored in Redis -> should return from Redis without hitting DB
        const secondRes = await request(app)
            .get('/user/get-profile')
            .set('x-user-id', USER_ID);

        // 9. Verify 200 response matches the cached profile and DB was NOT called
        expect(secondRes.status).toBe(200);
        expect(secondRes.body.status).toBe('success');
        expect(secondRes.body.data).toEqual(mockUser);
        expect(db.client.user.findUnique).not.toHaveBeenCalled();
        expect(loggerInfoSpy).toHaveBeenCalledWith(
            `User profile fetched from redis userId=${USER_ID}`
        );
    });

    test('returns 401 when x-user-id header is missing', async () => {
        // 1. Call private /user/get-profile route without x-user-id header
        const res = await request(app).get('/user/get-profile');

        // 2. Verify getUserContext rejects the request with 401 and skips DB
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('User context missing');
        expect(db.client.user.findUnique).not.toHaveBeenCalled();
    });
});
