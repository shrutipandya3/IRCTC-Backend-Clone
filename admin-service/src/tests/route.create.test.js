import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { db } from '../config/prisma.js';
import { producer, connectProducer } from '../config/kafka.js';
import { ADMIN_TOPICS } from '../kafka/producer/admin.producer.js';

// ---------------------------------------------------------------
// MOCKS (so the test runs without live Postgres or Kafka broker)
// ---------------------------------------------------------------
// 1. Mock Prisma: control Train, Route, and Station queries
vi.mock('../config/prisma.js', () => ({
    db: {
        client: {
            train: {
                findUnique: vi.fn(),
            },
            route: {
                findUnique: vi.fn(),
                create: vi.fn(),
            },
            station: {
                findMany: vi.fn(),
            },
        },
    },
}));

// 2. Mock Kafka config: keep AdminProducer logic real, and intercept producer.send()
vi.mock('../config/kafka.js', () => ({
    ADMIN_TOPICS: {
        STATION_CREATED: 'admin.station.created',
        TRAIN_CREATED: 'admin.train.created',
        ROUTE_CREATED: 'admin.route.created',
    },
    connectProducer: vi.fn().mockResolvedValue(undefined),
    disconnectProducer: vi.fn().mockResolvedValue(undefined),
    producer: {
        send: vi.fn().mockResolvedValue([{ partition: 0, baseOffset: '0' }]),
        events: { CONNECT: 'producer.connect', DISCONNECT: 'producer.disconnect' },
        on: vi.fn(),
    },
}));

// ---------------------------------------------------------------
// TEST DATA
// ---------------------------------------------------------------
const USER_ID = '55555555-5555-4555-8555-555555555555';
const TRAIN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROUTE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STATION_1_ID = '11111111-1111-4111-8111-111111111111';
const STATION_2_ID = '22222222-2222-4222-8222-222222222222';
const STATION_3_ID = '33333333-3333-4333-8333-333333333333';

const TRAIN_WITH_SEATS = {
    id: TRAIN_ID,
    trainNumber: '12951',
    trainName: 'Mumbai Rajdhani Express',
    coachName: 'AC',
    totalSeats: 2,
    seats: [
        { id: 'seat-1', trainId: TRAIN_ID, seatNumber: 1, seatType: 'LOWER', price: 1800 },
        { id: 'seat-2', trainId: TRAIN_ID, seatNumber: 2, seatType: 'MIDDLE', price: 1650 },
    ],
};

// Intentionally pass stations out of sequence order to verify train.service.js sorts them
const ROUTE_PAYLOAD = {
    trainId: TRAIN_ID,
    stations: [
        {
            stationId: STATION_3_ID,
            sequenceNumber: 3,
            arrivalTime: '08:00',
            departureTime: null,
            distanceFromOrigin: 1384,
        },
        {
            stationId: STATION_1_ID,
            sequenceNumber: 1,
            arrivalTime: null,
            departureTime: '16:55',
            distanceFromOrigin: 0,
        },
        {
            stationId: STATION_2_ID,
            sequenceNumber: 2,
            arrivalTime: '22:15',
            departureTime: '22:20',
            distanceFromOrigin: 492,
        },
    ],
};

const CREATED_ROUTE = {
    id: ROUTE_ID,
    trainId: TRAIN_ID,
    routeStations: [
        {
            id: 'rs-1',
            routeId: ROUTE_ID,
            stationId: STATION_1_ID,
            sequenceNumber: 1,
            arrivalTime: null,
            departureTime: '16:55',
            distanceFromOrigin: 0,
            station: { id: STATION_1_ID, code: 'MMCT', name: 'Mumbai Central' },
        },
        {
            id: 'rs-2',
            routeId: ROUTE_ID,
            stationId: STATION_2_ID,
            sequenceNumber: 2,
            arrivalTime: '22:15',
            departureTime: '22:20',
            distanceFromOrigin: 492,
            station: { id: STATION_2_ID, code: 'BRC', name: 'Vadodara Junction' },
        },
        {
            id: 'rs-3',
            routeId: ROUTE_ID,
            stationId: STATION_3_ID,
            sequenceNumber: 3,
            arrivalTime: '08:00',
            departureTime: null,
            distanceFromOrigin: 1384,
            station: { id: STATION_3_ID, code: 'NDLS', name: 'New Delhi' },
        },
    ],
};

beforeEach(() => {
    vi.clearAllMocks();
});

describe('POST /train/route (admin-service behind api-gateway)', () => {
    test('creates route with ordered stations in DB and publishes ROUTE_CREATED event to Kafka', async () => {
        // STEP 1: Mock train lookup (with seats), empty existing route, and all 3 stations existing in Postgres
        db.client.train.findUnique.mockResolvedValueOnce(TRAIN_WITH_SEATS);
        db.client.route.findUnique.mockResolvedValueOnce(null);
        db.client.station.findMany.mockResolvedValueOnce([
            { id: STATION_1_ID },
            { id: STATION_2_ID },
            { id: STATION_3_ID },
        ]);
        db.client.route.create.mockResolvedValueOnce(CREATED_ROUTE);

        // STEP 2: Hit admin-service POST /train/route (gateway attaches x-user-id after JWT verification)
        const res = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send(ROUTE_PAYLOAD);

        // STEP 3: Verify HTTP 201 response and returned route payload
        expect(res.status).toBe(201);
        expect(res.body.status).toBe('success');
        expect(res.body.message).toBe('Route created successfully');
        expect(res.body.data).toEqual(CREATED_ROUTE);

        // STEP 4: Verify Postgres verified train, route uniqueness, stations, and created sorted RouteStations
        expect(db.client.train.findUnique).toHaveBeenCalledWith({
            where: { id: TRAIN_ID },
            include: { seats: { orderBy: { seatNumber: 'asc' } } },
        });
        expect(db.client.route.findUnique).toHaveBeenCalledWith({
            where: { trainId: TRAIN_ID },
        });
        expect(db.client.station.findMany).toHaveBeenCalledWith({
            where: { id: { in: [STATION_3_ID, STATION_1_ID, STATION_2_ID] } },
            select: { id: true },
        });
        expect(db.client.route.create).toHaveBeenCalledWith({
            data: {
                trainId: TRAIN_ID,
                routeStations: {
                    create: [
                        {
                            stationId: STATION_1_ID,
                            sequenceNumber: 1,
                            arrivalTime: null,
                            departureTime: '16:55',
                            distanceFromOrigin: 0,
                        },
                        {
                            stationId: STATION_2_ID,
                            sequenceNumber: 2,
                            arrivalTime: '22:15',
                            departureTime: '22:20',
                            distanceFromOrigin: 492,
                        },
                        {
                            stationId: STATION_3_ID,
                            sequenceNumber: 3,
                            arrivalTime: '08:00',
                            departureTime: null,
                            distanceFromOrigin: 1384,
                        },
                    ],
                },
            },
            include: {
                routeStations: {
                    orderBy: { sequenceNumber: 'asc' },
                    include: { station: true },
                },
            },
        });

        // STEP 5: Verify AdminProducer connected and published ROUTE_CREATED with route + trainWithSeats
        expect(connectProducer).toHaveBeenCalledTimes(1);
        expect(producer.send).toHaveBeenCalledTimes(1);

        const kafkaCall = producer.send.mock.calls[0][0];
        expect(kafkaCall.topic).toBe(ADMIN_TOPICS.ROUTE_CREATED); // 'admin.route.created'
        expect(kafkaCall.messages).toHaveLength(1);
        expect(kafkaCall.messages[0].key).toBe(`route-${ROUTE_ID}`);

        const publishedEvent = JSON.parse(kafkaCall.messages[0].value);
        expect(publishedEvent.eventType).toBe('ROUTE_CREATED');
        expect(publishedEvent.data).toEqual({ route: CREATED_ROUTE, train: TRAIN_WITH_SEATS });
        expect(publishedEvent.timestamp).toBeDefined();
    });

    test('returns 404 NotFoundError when train does not exist', async () => {
        // STEP 1: Pretend train does not exist in Postgres
        db.client.train.findUnique.mockResolvedValueOnce(null);

        // STEP 2: Send create route request
        const res = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send(ROUTE_PAYLOAD);

        // STEP 3: Verify 404 error, no route create, and no Kafka event published
        expect(res.status).toBe(404);
        expect(res.body.message).toBe(`Train not found with id ${TRAIN_ID}`);
        expect(db.client.route.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 409 ConflictError when route already exists for train', async () => {
        // STEP 1: Train exists, and a route already exists for that trainId
        db.client.train.findUnique.mockResolvedValueOnce(TRAIN_WITH_SEATS);
        db.client.route.findUnique.mockResolvedValueOnce({ id: ROUTE_ID, trainId: TRAIN_ID });

        // STEP 2: Send create route request
        const res = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send(ROUTE_PAYLOAD);

        // STEP 3: Verify 409 error, no route create, and no Kafka event published
        expect(res.status).toBe(409);
        expect(res.body.message).toBe(`Route already exists for train ${TRAIN_ID}`);
        expect(db.client.route.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 400 BadRequestError when any station does not exist in Postgres', async () => {
        // STEP 1: Train exists, no existing route, but only 2 of 3 stations exist in DB
        db.client.train.findUnique.mockResolvedValueOnce(TRAIN_WITH_SEATS);
        db.client.route.findUnique.mockResolvedValueOnce(null);
        db.client.station.findMany.mockResolvedValueOnce([
            { id: STATION_1_ID },
            { id: STATION_2_ID },
        ]);

        // STEP 2: Send create route request
        const res = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send(ROUTE_PAYLOAD);

        // STEP 3: Verify 400 error, no route create, and no Kafka event published
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('One or more stations do not exist');
        expect(db.client.route.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 400 BadRequestError when sequence numbers are not continuous from 1', async () => {
        // STEP 1: Train, route uniqueness, and stations pass, but sequence numbers skip 2 (1 and 3)
        db.client.train.findUnique.mockResolvedValueOnce(TRAIN_WITH_SEATS);
        db.client.route.findUnique.mockResolvedValueOnce(null);
        db.client.station.findMany.mockResolvedValueOnce([
            { id: STATION_1_ID },
            { id: STATION_2_ID },
        ]);

        // STEP 2: Send create route request with gap in sequenceNumber (1, 3)
        const res = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send({
                trainId: TRAIN_ID,
                stations: [
                    { stationId: STATION_1_ID, sequenceNumber: 1, distanceFromOrigin: 0 },
                    { stationId: STATION_2_ID, sequenceNumber: 3, distanceFromOrigin: 492 },
                ],
            });

        // STEP 3: Verify 400 error, no route create, and no Kafka event published
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Station sequence numbers must be continuous and start from 1');
        expect(db.client.route.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 400 BadRequestError when fewer than 2 stations or required fields are missing', async () => {
        // STEP 1: Send fewer than 2 stations
        const singleStationRes = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send({
                trainId: TRAIN_ID,
                stations: [{ stationId: STATION_1_ID, sequenceNumber: 1 }],
            });

        expect(singleStationRes.status).toBe(400);
        expect(singleStationRes.body.message).toBe('At least 2 stations are required to create a route');

        // STEP 2: Send missing trainId
        const missingTrainRes = await request(app)
            .post('/train/route')
            .set('x-user-id', USER_ID)
            .send({ stations: ROUTE_PAYLOAD.stations });

        expect(missingTrainRes.status).toBe(400);
        expect(missingTrainRes.body.message).toBe('trainId and stations array are required');
        expect(db.client.train.findUnique).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 401 UnauthorizedError when x-user-id header is missing', async () => {
        // STEP 1: Hit /train/route without x-user-id header
        const res = await request(app).post('/train/route').send(ROUTE_PAYLOAD);

        // STEP 2: Verify getUserContext blocks request with 401
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('User context missing');
        expect(db.client.train.findUnique).not.toHaveBeenCalled();
    });
});
