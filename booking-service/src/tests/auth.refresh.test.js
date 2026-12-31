import { describe, test, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcrypt';
import app from '../app.js';
import { config } from '../config/config.js';
import { redis } from '../config/redis.js';
import { db } from '../config/prisma.js';
import { verifyAccessToken, verifyRefreshToken } from '../utils/auth.js';

// ---------------------------------------------------------------
// MOCKS (so the test never touches the real Postgres database)
// ---------------------------------------------------------------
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
// TEST DATA & HELPERS
// ---------------------------------------------------------------
const EMAIL = 'refresh.user@example.com';
const PASSWORD = 'StrongPass@123';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const USER_CACHE_KEY = `user:${USER_ID}`;

// Use consistent device headers across /login and /refresh so getDeviceFingerprint produces the same deviceId
const DEVICE_HEADERS = {
    'User-Agent': 'Vitest-Refresh-Agent/1.0',
    Accept: 'application/json',
};

let mockUser = null;

// Clean up Redis keys created for this test user
const cleanupRedisKeys = async () => {
    const refreshKeys = await redis.client.keys(`auth:refresh:${USER_ID}:*`);
    const keysToDelete = [USER_CACHE_KEY, ...refreshKeys];
    if (keysToDelete.length > 0) {
        await redis.client.del(keysToDelete);
    }
};

// Extract a cookie value by name from Set-Cookie response headers
const extractCookieValue = (cookies, name) => {
    const rawCookie = cookies.find((c) => c.startsWith(`${name}=`));
    if (!rawCookie) return null;
    return rawCookie.split(';')[0].split('=')[1];
};

// Connect to real Redis and prepare a verified mock user before running tests
beforeAll(async () => {
    await redis.connect();
    const hashedPassword = await bcrypt.hash(PASSWORD, 10);
    mockUser = {
        id: USER_ID,
        firstName: 'Refresh',
        lastName: 'User',
        email: EMAIL,
        password: hashedPassword,
        emailVerified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
});

afterAll(async () => {
    await redis.disconnect();
});

beforeEach(async () => {
    await cleanupRedisKeys();
    db.client.user.findUnique.mockResolvedValue(mockUser);
});

afterEach(async () => {
    await cleanupRedisKeys();
    vi.clearAllMocks();
});

describe('POST /auth/refresh', () => {
    test('rotates accessToken and refreshToken from cookie and updates jti in Redis', async () => {
        // STEP 1: Log in first to obtain initial accessToken, refreshToken cookies, and Redis jti
        const loginRes = await request(app)
            .post('/auth/login')
            .set(DEVICE_HEADERS)
            .send({ email: EMAIL, password: PASSWORD });

        expect(loginRes.status).toBe(200);

        // STEP 2: Save old accessToken, old refreshToken, and old jti from the login response
        const loginCookies = loginRes.headers['set-cookie'] || [];
        const oldAccessToken = extractCookieValue(loginCookies, 'accessToken');
        const oldRefreshToken = extractCookieValue(loginCookies, 'refreshToken');

        expect(oldAccessToken).toBeTruthy();
        expect(oldRefreshToken).toBeTruthy();

        const decodedOldRefresh = verifyRefreshToken(oldRefreshToken);
        const oldJti = decodedOldRefresh.jti;

        const initialKeys = await redis.client.keys(`auth:refresh:${USER_ID}:*`);
        expect(initialKeys).toHaveLength(1);
        const refreshKey = initialKeys[0];
        expect(await redis.client.get(refreshKey)).toBe(oldJti);

        // STEP 3: Wait >1s so JWT `iat` advances and the new accessToken string differs from oldAccessToken
        await new Promise((resolve) => setTimeout(resolve, 1100));

        // STEP 4: Send POST /auth/refresh with the old refreshToken cookie and same device headers
        const refreshRes = await request(app)
            .post('/auth/refresh')
            .set(DEVICE_HEADERS)
            .set('Cookie', [`refreshToken=${oldRefreshToken}`]);

        // STEP 5: Verify 200 response
        expect(refreshRes.status).toBe(200);
        expect(refreshRes.body.status).toBe('success');
        expect(refreshRes.body.message).toBe('Tokens refreshed successfully');

        // STEP 6: Extract new accessToken and refreshToken from Set-Cookie headers
        const refreshCookies = refreshRes.headers['set-cookie'] || [];
        const newAccessCookieHeader = refreshCookies.find((c) => c.startsWith('accessToken='));
        const newRefreshCookieHeader = refreshCookies.find((c) => c.startsWith('refreshToken='));

        expect(newAccessCookieHeader).toBeDefined();
        expect(newAccessCookieHeader).toContain('HttpOnly');
        expect(newAccessCookieHeader).toContain('SameSite=Strict');

        expect(newRefreshCookieHeader).toBeDefined();
        expect(newRefreshCookieHeader).toContain('HttpOnly');
        expect(newRefreshCookieHeader).toContain('SameSite=Strict');

        const newAccessToken = extractCookieValue(refreshCookies, 'accessToken');
        const newRefreshToken = extractCookieValue(refreshCookies, 'refreshToken');

        expect(newAccessToken).toBeTruthy();
        expect(newRefreshToken).toBeTruthy();

        // STEP 7: Compare old vs new tokens and verify new JWT payloads
        expect(newAccessToken).not.toBe(oldAccessToken);
        expect(newRefreshToken).not.toBe(oldRefreshToken);

        const decodedNewAccess = verifyAccessToken(newAccessToken);
        const decodedNewRefresh = verifyRefreshToken(newRefreshToken);
        expect(decodedNewAccess.userId).toBe(USER_ID);
        expect(decodedNewRefresh.userId).toBe(USER_ID);
        expect(decodedNewRefresh.jti).toBeDefined();
        expect(decodedNewRefresh.jti).not.toBe(oldJti);

        // STEP 8: Verify the new jti replaced the old jti in Redis with a valid TTL
        const storedNewJti = await redis.client.get(refreshKey);
        expect(storedNewJti).toBe(decodedNewRefresh.jti);
        expect(storedNewJti).not.toBe(oldJti);

        const ttl = await redis.client.ttl(refreshKey);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(config.jwt.refreshTokenExpSec);
    });

    test('returns 403 and revokes Redis session if an old refreshToken is reused', async () => {
        // STEP 1: Log in to get the initial refreshToken
        const loginRes = await request(app)
            .post('/auth/login')
            .set(DEVICE_HEADERS)
            .send({ email: EMAIL, password: PASSWORD });

        const oldRefreshToken = extractCookieValue(loginRes.headers['set-cookie'] || [], 'refreshToken');

        // STEP 2: Rotate once so Redis now stores the newer jti
        const firstRefreshRes = await request(app)
            .post('/auth/refresh')
            .set(DEVICE_HEADERS)
            .set('Cookie', [`refreshToken=${oldRefreshToken}`]);

        expect(firstRefreshRes.status).toBe(200);

        // STEP 3: Replay the old refreshToken -> should fail with 403 and delete the Redis key
        const reuseRes = await request(app)
            .post('/auth/refresh')
            .set(DEVICE_HEADERS)
            .set('Cookie', [`refreshToken=${oldRefreshToken}`]);

        expect(reuseRes.status).toBe(403);
        expect(reuseRes.body.message).toBe('Invalid refresh token');

        const remainingKeys = await redis.client.keys(`auth:refresh:${USER_ID}:*`);
        expect(remainingKeys).toHaveLength(0);
    });

    test('returns 401 when refreshToken cookie is missing', async () => {
        // STEP 1: Call /auth/refresh without any cookie
        const res = await request(app).post('/auth/refresh').set(DEVICE_HEADERS);

        // STEP 2: Verify 401 UnauthorizedError
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Refresh token missing');
    });
});
