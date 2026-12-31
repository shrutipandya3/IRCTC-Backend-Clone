import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import axios from 'axios';
import app from '../app.js';
import { config } from '../config/config.js';
import { generateAccessToken } from '../utils/auth.js';

// ---------------------------------------------------------------
// MOCKS
// ---------------------------------------------------------------
// Mock axios so we can test the full api-gateway flow (rateLimiter, requireAuth,
// circuitBreaker, proxy path transformation) without needing live user-service/admin-service.
vi.mock('axios', () => ({
    default: vi.fn(),
}));

const USER_ID = '55555555-5555-4555-8555-555555555555';
const ADMIN_SERVICE_URL = config.services.adminService.url;
const USER_SERVICE_URL = config.services.userService.url;

const STATION_BODY = {
    name: 'Bangalore Station',
    code: 'BGLR',
    city: 'Bangalore',
    state: 'Karnatka',
};

const CREATED_STATION = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ...STATION_BODY,
    createdAt: '2026-12-11T13:30:00.000Z',
    updatedAt: '2026-12-11T13:30:00.000Z',
};

beforeEach(() => {
    vi.clearAllMocks();
});

describe('API Gateway -> POST /api/admin/station (after login)', () => {
    test('logs in via gateway, receives accessToken cookie, and creates station through /api/admin/station', async () => {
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

        // STEP 3: Hit login through api-gateway first (just like Postman)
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

        // Extract the accessToken cookie returned by the login response
        const cookies = loginRes.headers['set-cookie'] || [];
        const accessCookie = cookies.find((c) => c.startsWith('accessToken='));
        expect(accessCookie).toBeDefined();

        // STEP 4: Mock admin-service POST /station response
        axios.mockResolvedValueOnce({
            status: 201,
            headers: {},
            data: {
                status: 'success',
                message: 'Station created successfully',
                data: CREATED_STATION,
            },
        });

        // STEP 5: Hit POST /api/admin/station on api-gateway using the login accessToken cookie
        const stationRes = await request(app)
            .post('/api/admin/station')
            .set('Cookie', [accessCookie.split(';')[0]])
            .send(STATION_BODY);

        // STEP 6: Verify api-gateway returns 201 with the created station
        expect(stationRes.status).toBe(201);
        expect(stationRes.body.status).toBe('success');
        expect(stationRes.body.message).toBe('Station created successfully');
        expect(stationRes.body.data).toEqual(CREATED_STATION);

        // STEP 7: Verify proxy.js stripped "/api/admin" -> "/station", forwarded body, and set x-user-id
        expect(axios).toHaveBeenCalledTimes(2);
        const forwarded = axios.mock.calls[1][0];
        expect(forwarded.method).toBe('POST');
        expect(forwarded.url).toBe(`${ADMIN_SERVICE_URL}/station`);
        expect(forwarded.headers['x-user-id']).toBe(USER_ID);
        expect(forwarded.data).toEqual(STATION_BODY);
    });

    test('blocks POST /api/admin/station with 401 when user is not logged in (no accessToken cookie)', async () => {
        // STEP 1: Hit /api/admin/station without accessToken cookie
        const res = await request(app).post('/api/admin/station').send(STATION_BODY);

        // STEP 2: Verify requireAuth rejects at api-gateway before calling admin-service
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Access token missing');
        expect(axios).not.toHaveBeenCalled();
    });
});
