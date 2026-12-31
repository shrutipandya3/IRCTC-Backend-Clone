import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import axios from 'axios';
import app from '../app.js';
import { config } from '../config/config.js';
import { generateAccessToken } from '../utils/auth.js';

// ---------------------------------------------------------------
// MOCKS
// ---------------------------------------------------------------
// Mock axios so api-gateway does not require a separately running user-service process.
// Everything inside api-gateway (CORS, helmet, rateLimiter, requireAuth, circuitBreaker, proxy)
// runs for real; only the outgoing HTTP call to user-service is intercepted.
vi.mock('axios', () => ({
    default: vi.fn(),
}));

const USER_ID = '44444444-4444-4444-8444-444444444444';
const USER_SERVICE_URL = config.services.userService.url;

beforeEach(() => {
    vi.clearAllMocks();
});

describe('API Gateway -> user-service routing', () => {
    test('forwards POST /api/users/auth/login to user-service /auth/login and returns Set-Cookie tokens', async () => {
        // 1. Mock what user-service returns when /auth/login succeeds
        axios.mockResolvedValueOnce({
            status: 200,
            headers: {
                'set-cookie': [
                    'accessToken=mock-access-jwt; Path=/; HttpOnly; SameSite=Strict',
                    'refreshToken=mock-refresh-jwt; Path=/; HttpOnly; SameSite=Strict',
                ],
            },
            data: {
                status: 'success',
                message: 'Logged in successfully',
                data: { id: USER_ID, email: 'test@example.com' },
            },
        });

        // 2. Hit api-gateway's login route
        const res = await request(app)
            .post('/api/users/auth/login')
            .send({ email: 'test@example.com', password: 'StrongPass@123' });

        // 3. Verify response status, body, and forwarded cookies from user-service
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('success');
        expect(res.body.data).toEqual({ id: USER_ID, email: 'test@example.com' });

        const cookies = res.headers['set-cookie'] || [];
        expect(cookies.some((c) => c.startsWith('accessToken='))).toBe(true);
        expect(cookies.some((c) => c.startsWith('refreshToken='))).toBe(true);

        // 4. Verify proxy.js stripped "/api/users" and called user-service at "/auth/login"
        expect(axios).toHaveBeenCalledTimes(1);
        const forwarded = axios.mock.calls[0][0];
        expect(forwarded.method).toBe('POST');
        expect(forwarded.url).toBe(`${USER_SERVICE_URL}/auth/login`);
        expect(forwarded.data).toEqual({
            email: 'test@example.com',
            password: 'StrongPass@123',
        });
    });

    test('validates JWT in requireAuth, sets x-user-id, and forwards GET /api/users/user/get-profile', async () => {
        // 1. Generate a real JWT accessToken using api-gateway's JWT_ACCESS_SECRET
        const accessToken = generateAccessToken(USER_ID);

        // 2. Mock user-service /user/get-profile response
        axios.mockResolvedValueOnce({
            status: 200,
            headers: {},
            data: {
                status: 'success',
                message: 'User profile fetched successfully',
                data: { id: USER_ID, email: 'test@example.com' },
            },
        });

        // 3. Hit private profile route through api-gateway with accessToken cookie
        //    (also send a spoofed x-user-id header to verify app.js strips it and requireAuth sets the real one)
        const res = await request(app)
            .get('/api/users/user/get-profile')
            .set('x-user-id', 'spoofed-attacker-id')
            .set('Cookie', [`accessToken=${accessToken}`]);

        // 4. Verify gateway returned 200 with user profile
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ id: USER_ID, email: 'test@example.com' });

        // 5. Verify proxy.js called user-service "/user/get-profile" with real x-user-id header
        expect(axios).toHaveBeenCalledTimes(1);
        const forwarded = axios.mock.calls[0][0];
        expect(forwarded.method).toBe('GET');
        expect(forwarded.url).toBe(`${USER_SERVICE_URL}/user/get-profile`);
        expect(forwarded.headers['x-user-id']).toBe(USER_ID);
    });

    test('blocks GET /api/users/user/get-profile with 401 before proxying when accessToken cookie is missing', async () => {
        // 1. Hit private profile route without accessToken cookie
        const res = await request(app).get('/api/users/user/get-profile');

        // 2. Verify requireAuth rejected at the gateway and user-service was never called
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Access token missing');
        expect(axios).not.toHaveBeenCalled();
    });
});
