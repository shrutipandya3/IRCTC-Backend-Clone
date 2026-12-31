import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import axios from 'axios';
import app from '../app.js';
import { config } from '../config/config.js';

// ---------------------------------------------------------------
// MOCKS
// ---------------------------------------------------------------
// Mock axios so login requests succeed quickly while testing api-gateway's authLimiter.
// authLimiter runs with its real config from .env (RATE_LIMIT_AUTH_MAX=10 in MINUTES=15).
vi.mock('axios', () => ({
    default: vi.fn(),
}));

beforeEach(() => {
    vi.clearAllMocks();
    axios.mockResolvedValue({
        status: 200,
        headers: {},
        data: { status: 'success', message: 'Logged in successfully' },
    });
});

describe('API Gateway rate limiting on POST /api/users/auth/login', () => {
    test('blocks requests with 429 after exceeding auth rate limit within 15 minutes', async () => {
        const maxAllowed = config.rateLimit.auth.max; // 10 from .env
        const totalRequests = 21; // hit > 20 times as requested
        const statuses = [];

        // STEP 1: Hit the login route 21 times back-to-back from the same client
        for (let i = 1; i <= totalRequests; i++) {
            const res = await request(app)
                .post('/api/users/auth/login')
                .send({ email: 'ratelimit@example.com', password: 'StrongPass@123' });

            statuses.push(res.status);

            // STEP 2: Once rate limit is exceeded, verify 429 error payload format from error.middleware.js
            if (i > maxAllowed) {
                expect(res.status).toBe(429);
                expect(res.body.message).toBe('Too many requests');
            }
        }

        // STEP 3: First `maxAllowed` requests passed through to user-service (200); remaining returned 429
        expect(statuses.slice(0, maxAllowed).every((code) => code === 200)).toBe(true);
        expect(statuses.slice(maxAllowed).every((code) => code === 429)).toBe(true);

        // STEP 4: Verify blocked requests (11..21) never reached axios / user-service
        expect(axios).toHaveBeenCalledTimes(maxAllowed);
    });
});
