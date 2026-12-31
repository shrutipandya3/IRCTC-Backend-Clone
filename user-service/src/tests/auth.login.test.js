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
// Replace Prisma user lookup so we can control the returned user record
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
// Messy casing and spaces on purpose: the controller should normalize email
const RAW_EMAIL = '  Test.User@Example.COM  ';
const CLEAN_EMAIL = 'test.user@example.com';
const PASSWORD = 'StrongPass@123';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const USER_CACHE_KEY = `user:${USER_ID}`;

let mockUser = null;

// Helper to clean up any refresh jti and user cache keys created for this test user
const cleanupRedisKeys = async () => {
    const refreshKeys = await redis.client.keys(`auth:refresh:${USER_ID}:*`);
    const keysToDelete = [USER_CACHE_KEY, ...refreshKeys];
    if (keysToDelete.length > 0) {
        await redis.client.del(keysToDelete);
    }
};

// Helper to extract a cookie value by name from Set-Cookie header strings
const extractCookieValue = (cookies, name) => {
    const rawCookie = cookies.find((c) => c.startsWith(`${name}=`));
    if (!rawCookie) return null;
    return rawCookie.split(';')[0].split('=')[1];
};

// This test uses REAL Redis (make sure Redis is running)
beforeAll(async () => {
    // 1. Connect to Redis and prepare a fake verified user with a real bcrypt password hash
    await redis.connect();
    const hashedPassword = await bcrypt.hash(PASSWORD, 10);
    mockUser = {
        id: USER_ID,
        firstName: 'Test',
        lastName: 'User',
        email: CLEAN_EMAIL,
        password: hashedPassword,
        emailVerified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
});

afterAll(async () => {
    await redis.disconnect();
});

// Start every test from a clean Redis state and fresh Prisma mock
beforeEach(async () => {
    await cleanupRedisKeys();
    db.client.user.findUnique.mockResolvedValue(mockUser);
});

// Remove Redis keys created during the test and reset mock call history
afterEach(async () => {
    await cleanupRedisKeys();
    vi.clearAllMocks();
});

describe('POST /auth/login', () => {
    test('logs in user, sets accessToken and refreshToken cookies, and stores jti and user in Redis', async () => {
        // STEP 1: Call the login endpoint with email and password (gateway strips /api/users -> /auth/login)
        const res = await request(app)
            .post('/auth/login')
            .set('User-Agent', 'Vitest-Agent/1.0')
            .set('Accept', 'application/json')
            .send({
                email: RAW_EMAIL,
                password: PASSWORD,
            });

        // STEP 2: Verify HTTP 200 response status, message, and user payload (without password)
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('success');
        expect(res.body.message).toBe('Logged in successfully');
        expect(res.body.data).toMatchObject({
            id: USER_ID,
            firstName: 'Test',
            lastName: 'User',
            email: CLEAN_EMAIL,
            emailVerified: true,
        });
        expect(res.body.data.password).toBeUndefined();

        // STEP 3: Verify Prisma was queried using the trimmed, lowercased email
        expect(db.client.user.findUnique).toHaveBeenCalledWith({
            where: { email: CLEAN_EMAIL },
        });

        // STEP 4: Verify accessToken and refreshToken cookies are set with security flags
        const cookies = res.headers['set-cookie'] || [];
        const accessCookieHeader = cookies.find((c) => c.startsWith('accessToken='));
        const refreshCookieHeader = cookies.find((c) => c.startsWith('refreshToken='));

        expect(accessCookieHeader).toBeDefined();
        expect(accessCookieHeader).toContain('HttpOnly');
        expect(accessCookieHeader).toContain('SameSite=Strict');

        expect(refreshCookieHeader).toBeDefined();
        expect(refreshCookieHeader).toContain('HttpOnly');
        expect(refreshCookieHeader).toContain('SameSite=Strict');

        // STEP 5: Decode and verify both JWTs from cookies
        const accessToken = extractCookieValue(cookies, 'accessToken');
        const refreshToken = extractCookieValue(cookies, 'refreshToken');
        expect(accessToken).toBeTruthy();
        expect(refreshToken).toBeTruthy();

        const decodedAccess = verifyAccessToken(accessToken);
        const decodedRefresh = verifyRefreshToken(refreshToken);
        expect(decodedAccess.userId).toBe(USER_ID);
        expect(decodedRefresh.userId).toBe(USER_ID);
        expect(decodedRefresh.jti).toBeDefined();

        // STEP 6: Verify the refresh jti is stored in Redis under auth:refresh:<userId>:<deviceId>
        const refreshKeys = await redis.client.keys(`auth:refresh:${USER_ID}:*`);
        expect(refreshKeys).toHaveLength(1);

        const storedJti = await redis.client.get(refreshKeys[0]);
        expect(storedJti).toBe(decodedRefresh.jti);

        const jtiTtl = await redis.client.ttl(refreshKeys[0]);
        expect(jtiTtl).toBeGreaterThan(0);
        expect(jtiTtl).toBeLessThanOrEqual(config.jwt.refreshTokenExpSec);

        // STEP 7: Verify user details are cached in Redis under user:<userId> without password
        const storedUserRaw = await redis.client.get(USER_CACHE_KEY);
        expect(storedUserRaw).not.toBeNull();

        const storedUser = JSON.parse(storedUserRaw);
        expect(storedUser).toMatchObject({
            id: USER_ID,
            firstName: 'Test',
            lastName: 'User',
            email: CLEAN_EMAIL,
            emailVerified: true,
        });
        expect(storedUser.password).toBeUndefined();

        const userTtl = await redis.client.ttl(USER_CACHE_KEY);
        expect(userTtl).toBeGreaterThan(0);
        expect(userTtl).toBeLessThanOrEqual(config.jwt.refreshTokenExpSec);
    });

    test('returns 400 when password is wrong and does not write jti or user to Redis', async () => {
        // STEP 1: Call login with an incorrect password
        const res = await request(app).post('/auth/login').send({
            email: RAW_EMAIL,
            password: 'WrongPassword@999',
        });

        // STEP 2: Verify 400 error response and no auth cookies set
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Invalid email or password');
        expect(res.headers['set-cookie']).toBeUndefined();

        // STEP 3: Verify neither jti nor user details were stored in Redis
        const refreshKeys = await redis.client.keys(`auth:refresh:${USER_ID}:*`);
        expect(refreshKeys).toHaveLength(0);
        expect(await redis.client.get(USER_CACHE_KEY)).toBeNull();
    });
});
