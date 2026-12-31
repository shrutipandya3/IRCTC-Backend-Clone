import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import axios from 'axios';
import app from '../app.js';
import { config } from '../config/config.js';
import { generateAccessToken } from '../utils/auth.js';

// ---------------------------------------------------------------
// MOCKS
// ---------------------------------------------------------------
// Mock axios so we test the full api-gateway flow (rateLimiter, requireAuth,
// circuitBreaker, proxy path transformation) without needing live user-service/admin-service.
vi.mock('axios', () => ({
    default: vi.fn(),
}));

const USER_ID = '55555555-5555-4555-8555-555555555555';
const ADMIN_SERVICE_URL = config.services.adminService.url;
const USER_SERVICE_URL = config.services.userService.url;

const TRAIN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROUTE_BODY = {
    trainId: TRAIN_ID,
    stations: [
        {
            stationId: '11111111-1111-4111-8111-111111111111',
            sequenceNumber: 1,
            arrivalTime: null,
            departureTime: '16:55',
            distanceFromOrigin: 0,
        },
        {
            stationId: '22222222-2222-4222-8222-222222222222',
            sequenceNumber: 2,
            arrivalTime: '08:00',
            departureTime: null,
            distanceFromOrigin: 1384,
        },
    ],
};

const CREATED_ROUTE = {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    trainId: TRAIN_ID,
    routeStations: ROUTE_BODY.stations,
};

beforeEach(() => {
    vi.clearAllMocks();
});

describe('API Gateway -> POST /api/admin/train/route (after login)', () => {
    test('logs in via gateway, receives accessToken cookie, and creates route through /api/admin/train/route', async () => {
        // STEP 1: Prepare a real JWT accessToken (what user-service issues on login)
        const accessToken = generateAccessToken(USER_ID);

        // STEP 2: Mock user-service /auth/login response returning accessToken + refreshToken cookies
        axios.mockResolvedValueOnce({
            status: 200,
            headers: {
                'set-cookie': [
                    `accessToken=${accessToken}; Path=/; HttpOnly; SameSite=Strict`,
                    'refreshToken=mock-refresh-token; Path=/; HttpOnly; SameSite=Strict',
                ],
            },
            data: {
                status: 'success',
                message: 'Logged in successfully',
                data: { id: USER_ID, email: 'admin@example.com' },
            },
        });

        // STEP 3: Hit login through api-gateway first
        const loginRes = await request(app)
            .post('/api/users/auth/login')
            .send({ email: 'admin@example.com', password: 'StrongPass@123' });

        expect(loginRes.status).toBe(200);
        expect(axios).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'POST',
                url: `${USER_SERVICE_URL}/auth/login`,
            })
        );

        const cookies = loginRes.headers['set-cookie'] || [];
        const accessCookie = cookies.find((c) => c.startsWith('accessToken='));
        expect(accessCookie).toBeDefined();

        // STEP 4: Mock admin-service POST /train/route response
        axios.mockResolvedValueOnce({
            status: 201,
            headers: {},
            data: {
                status: 'success',
                message: 'Route created successfully',
                data: CREATED_ROUTE,
            },
        });

        // STEP 5: Hit POST /api/admin/train/route on api-gateway using the login accessToken cookie
        const routeRes = await request(app)
            .post('/api/admin/train/route')
            .set('Cookie', [accessCookie.split(';')[0]])
            .send(ROUTE_BODY);

        // STEP 6: Verify api-gateway returns 201 with the created route
        expect(routeRes.status).toBe(201);
        expect(routeRes.body.status).toBe('success');
        expect(routeRes.body.message).toBe('Route created successfully');
        expect(routeRes.body.data).toEqual(CREATED_ROUTE);

        // STEP 7: Verify proxy.js stripped "/api/admin" -> "/train/route", forwarded body, and set x-user-id
        expect(axios).toHaveBeenCalledTimes(2);
        const forwarded = axios.mock.calls[1][0];
        expect(forwarded.method).toBe('POST');
        expect(forwarded.url).toBe(`${ADMIN_SERVICE_URL}/train/route`);
        expect(forwarded.headers['x-user-id']).toBe(USER_ID);
        expect(forwarded.data).toEqual(ROUTE_BODY);
    });

    test('blocks POST /api/admin/train/route with 401 when user is not logged in (no accessToken cookie)', async () => {
        // STEP 1: Hit /api/admin/train/route without accessToken cookie
        const res = await request(app).post('/api/admin/train/route').send(ROUTE_BODY);

        // STEP 2: Verify requireAuth rejects at api-gateway before calling admin-service
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Access token missing');
        expect(axios).not.toHaveBeenCalled();
    });
});
