import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import axios from 'axios';
import app from '../app.js';
import { config } from '../config/config.js';
import { circuitBreakers, STATE } from '../services/circuitBreaker.js';

// ---------------------------------------------------------------
// MOCKS
// ---------------------------------------------------------------
// Instead of deleting files in user-service, mock axios to reject with a connection error.
// This simulates user-service being down (e.g. ECONNREFUSED) so CircuitBreaker counts failures.
vi.mock('axios', () => ({
    default: vi.fn(),
}));

beforeEach(() => {
    vi.clearAllMocks();

    // Reset circuit breaker state before test so failureCount starts at 0 and state is CLOSED
    const breaker = circuitBreakers.userService;
    breaker.failureCount = 0;
    breaker.status = STATE.CLOSED;
    breaker.nextAttempt = Date.now();
});

describe('API Gateway circuit breaker on POST /api/users/auth/login', () => {
    test('opens circuit after threshold (5) failures and fails fast with 503 without calling user-service', async () => {
        const threshold = config.circuitBreaker.threshold; // 5 from .env

        // STEP 1: Simulate user-service being down (network connection refused)
        axios.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5000'));

        // STEP 2: Hit login `threshold` (5) times.
        //         Each call tries axios, fails, and increments failureCount (1 -> 2 -> 3 -> 4 -> 5).
        for (let attempt = 1; attempt <= threshold; attempt++) {
            const res = await request(app)
                .post('/api/users/auth/login')
                .send({ email: 'cb@example.com', password: 'StrongPass@123' });

            // Raw network error bubbles to error.middleware.js as 500 while circuit is still CLOSED
            expect(res.status).toBe(500);
            expect(circuitBreakers.userService.getState().failureCount).toBe(attempt);
        }

        // STEP 3: After the 5th failure, the circuit breaker must now be OPEN
        expect(circuitBreakers.userService.getState().state).toBe(STATE.OPEN);
        expect(axios).toHaveBeenCalledTimes(threshold);

        // STEP 4: Hit login again (6th & 7th time) while circuit is OPEN.
        //         Gateway must fail fast with 503 ServiceUnavailableError and NOT call axios.
        axios.mockClear();

        for (let blockedCall = 1; blockedCall <= 2; blockedCall++) {
            const blockedRes = await request(app)
                .post('/api/users/auth/login')
                .send({ email: 'cb@example.com', password: 'StrongPass@123' });

            expect(blockedRes.status).toBe(503);
            expect(blockedRes.body.message).toBe('userService service is unavailable');
        }

        // STEP 5: Confirm downstream user-service (axios) was never hit while circuit was OPEN
        expect(axios).not.toHaveBeenCalled();
    });
});
