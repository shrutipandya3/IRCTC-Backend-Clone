import { describe, test, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { redis } from '../config/redis.js';
import { hmacFor } from '../utils/otp.js';
import notificationProducer from '../kafka/producer/notification.producer.js';

// ---------------------------------------------------------------
// MOCKS (so the test never touches Kafka or the real database)
// ---------------------------------------------------------------
// Replace the Kafka notification producer: no message is published,
// but we can inspect what WOULD have been sent (including the plain OTP)
vi.mock('../kafka/producer/notification.producer.js', () => ({
    default: {
        sendOtpEmail: vi.fn().mockResolvedValue(undefined),
    },
}));

// Replace Prisma: pretend no user exists with this email
vi.mock('../config/prisma.js', () => ({
    db: {
        client: {
            user: { findUnique: vi.fn().mockResolvedValue(null) },
        },
    },
}));

// ---------------------------------------------------------------
// TEST DATA
// ---------------------------------------------------------------
// Messy casing and spaces on purpose: the controller should clean it
const RAW_EMAIL = '  Test.User@Example.COM  ';
const CLEAN_EMAIL = 'test.user@example.com';
const PASSWORD = 'StrongPass@123';
const rateKey = `otp:rate:${CLEAN_EMAIL}`;

let sessionKey = null; // remembered so we can delete it after the test

// This test uses REAL Redis (make sure Redis is running)
beforeAll(async () => {
    await redis.connect();
});

afterAll(async () => {
    await redis.disconnect();
});

// Start every test from a clean state
beforeEach(async () => {
    await redis.client.del(rateKey);
});

// Remove the Redis keys this test created, and reset mock call history
afterEach(async () => {
    await redis.client.del(rateKey);
    if (sessionKey) await redis.client.del(sessionKey);
    sessionKey = null;
    vi.clearAllMocks();
});

describe('POST /auth/send-otp', () => {
    test('generates an OTP, stores it hashed in Redis, and sets the session cookie', async () => {
        // STEP 1: Call the API with valid data (gateway strips /api/users -> /auth/send-otp)
        const res = await request(app).post('/auth/send-otp').send({
            firstName: 'Test',
            lastName: 'User',
            email: RAW_EMAIL,
            password: PASSWORD,
            confirmPassword: PASSWORD,
        });

        console.log(res.status, res.body);

        // STEP 2: The API should answer 200 with the success message
        expect(res.status).toBe(200);
        expect(res.body.message).toBe('OTP sent successfully');

        // STEP 3: The cookie should exist and be httpOnly
        const cookies = res.headers['set-cookie'] || [];
        const sessionCookie = cookies.find((c) => c.startsWith('otpSessionId='));
        expect(sessionCookie).toBeDefined();
        expect(sessionCookie).toContain('HttpOnly');

        // Read the session id out of the cookie string ("otpSessionId=<id>; Path=/; ...")
        const otpSessionId = sessionCookie.split(';')[0].split('=')[1];
        sessionKey = `otp:session:${otpSessionId}`;

        // STEP 4: The Kafka producer method should be called once (but nothing is published).
        //         The email must be cleaned (trimmed + lowercased).
        expect(notificationProducer.sendOtpEmail).toHaveBeenCalledTimes(1);
        const { email, otp } = notificationProducer.sendOtpEmail.mock.calls[0][0];
        expect(email).toBe(CLEAN_EMAIL);

        // STEP 5: THE MAIN CHECK: the OTP is exactly 6 digits, numbers only
        expect(otp).toMatch(/^\d{6}$/);

        // STEP 6: The session must exist in Redis
        const stored = await redis.client.get(sessionKey);
        expect(stored).not.toBeNull();
        const { meta, hashedOtp } = JSON.parse(stored);

        // STEP 7: Stored signup data uses DB field names, password is hashed
        expect(meta.firstName).toBe('Test');
        expect(meta.lastName).toBe('User');
        expect(meta.email).toBe(CLEAN_EMAIL);
        expect(meta.hashedPassword).toBeDefined();
        expect(meta.hashedPassword).not.toBe(PASSWORD);

        // STEP 8: The plain OTP is NOT stored. Only its HMAC hash is,
        //         and it matches what we compute ourselves from email + otp.
        expect(hashedOtp).not.toBe(otp);
        expect(hashedOtp).toBe(hmacFor(CLEAN_EMAIL, otp));

        // STEP 9: The session expires on its own (TTL set, max 10 minutes)
        const ttl = await redis.client.ttl(sessionKey);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(10 * 60);

        // STEP 10: The rate counter went from nothing to 1, with a 1-hour expiry
        expect(await redis.client.get(rateKey)).toBe('1');
        const rateTtl = await redis.client.ttl(rateKey);
        expect(rateTtl).toBeGreaterThan(0);
        expect(rateTtl).toBeLessThanOrEqual(60 * 60);
    });
});