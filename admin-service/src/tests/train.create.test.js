import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { db } from '../config/prisma.js';
import { producer, connectProducer } from '../config/kafka.js';
import { ADMIN_TOPICS } from '../kafka/producer/admin.producer.js';

// ---------------------------------------------------------------
// MOCKS (so the test never writes to real Postgres or requires a running Kafka broker)
// ---------------------------------------------------------------
// 1. Mock Prisma: control findUnique and create calls on the Train table
vi.mock('../config/prisma.js', () => ({
    db: {
        client: {
            train: {
                findUnique: vi.fn(),
                create: vi.fn(),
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

// Intentionally pass seats out of order to verify train.service.js sorts by seatNumber asc
const TRAIN_PAYLOAD = {
    trainNumber: '12951',
    trainName: 'Mumbai Rajdhani Express',
    coachName: 'AC',
    seats: [
        { seatNumber: 3, seatType: 'UPPER', price: 1500 },
        { seatNumber: 1, seatType: 'LOWER', price: 1800 },
        { seatNumber: 2, seatType: 'MIDDLE', price: 1650 },
    ],
};

const CREATED_TRAIN = {
    id: TRAIN_ID,
    trainNumber: '12951',
    trainName: 'Mumbai Rajdhani Express',
    coachName: 'AC',
    totalSeats: 3,
    createdAt: '2026-12-14T09:40:00.000Z',
    updatedAt: '2026-12-14T09:40:00.000Z',
    seats: [
        { id: 'seat-1', trainId: TRAIN_ID, seatNumber: 1, seatType: 'LOWER', price: 1800 },
        { id: 'seat-2', trainId: TRAIN_ID, seatNumber: 2, seatType: 'MIDDLE', price: 1650 },
        { id: 'seat-3', trainId: TRAIN_ID, seatNumber: 3, seatType: 'UPPER', price: 1500 },
    ],
};

beforeEach(() => {
    vi.clearAllMocks();
});

describe('POST /train (admin-service behind api-gateway)', () => {
    test('creates train with sorted seats in DB and publishes TRAIN_CREATED event to Kafka', async () => {
        // STEP 1: Pretend no train exists with trainNumber 12951 yet, and return the created row on insert
        db.client.train.findUnique.mockResolvedValueOnce(null);
        db.client.train.create.mockResolvedValueOnce(CREATED_TRAIN);

        // STEP 2: Hit admin-service /train (gateway forwards x-user-id after verifying login JWT)
        const res = await request(app)
            .post('/train')
            .set('x-user-id', USER_ID)
            .send(TRAIN_PAYLOAD);

        // STEP 3: Verify HTTP 201 response and returned train payload (with seats sorted asc)
        expect(res.status).toBe(201);
        expect(res.body.status).toBe('success');
        expect(res.body.message).toBe('Train created successfully');
        expect(res.body.data).toEqual(CREATED_TRAIN);

        // STEP 4: Verify Postgres checked for duplicate trainNumber and created Train + sorted Seats
        expect(db.client.train.findUnique).toHaveBeenCalledWith({
            where: { trainNumber: '12951' },
        });
        expect(db.client.train.create).toHaveBeenCalledWith({
            data: {
                trainNumber: '12951',
                trainName: 'Mumbai Rajdhani Express',
                coachName: 'AC',
                totalSeats: 3,
                seats: {
                    create: [
                        { seatNumber: 1, seatType: 'LOWER', price: 1800 },
                        { seatNumber: 2, seatType: 'MIDDLE', price: 1650 },
                        { seatNumber: 3, seatType: 'UPPER', price: 1500 },
                    ],
                },
            },
            include: {
                seats: {
                    orderBy: { seatNumber: 'asc' },
                },
            },
        });

        // STEP 5: Verify AdminProducer connected and published TRAIN_CREATED event to Kafka
        expect(connectProducer).toHaveBeenCalledTimes(1);
        expect(producer.send).toHaveBeenCalledTimes(1);

        const kafkaCall = producer.send.mock.calls[0][0];
        expect(kafkaCall.topic).toBe(ADMIN_TOPICS.TRAIN_CREATED); // 'admin.train.created'
        expect(kafkaCall.messages).toHaveLength(1);
        expect(kafkaCall.messages[0].key).toBe(`train-${TRAIN_ID}`);

        const publishedEvent = JSON.parse(kafkaCall.messages[0].value);
        expect(publishedEvent.eventType).toBe('TRAIN_CREATED');
        expect(publishedEvent.data).toEqual(CREATED_TRAIN);
        expect(publishedEvent.timestamp).toBeDefined();
    });

    test('returns 409 ConflictError when trainNumber already exists and does not publish to Kafka', async () => {
        // STEP 1: Pretend a train with trainNumber 12951 is already in Postgres
        db.client.train.findUnique.mockResolvedValueOnce(CREATED_TRAIN);

        // STEP 2: Send create train request
        const res = await request(app)
            .post('/train')
            .set('x-user-id', USER_ID)
            .send(TRAIN_PAYLOAD);

        // STEP 3: Verify 409 conflict response, no DB create, and no Kafka message published
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Train already exists with train number 12951');
        expect(db.client.train.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 400 BadRequestError when duplicate seat numbers are provided', async () => {
        // STEP 1: Pretend trainNumber does not exist yet
        db.client.train.findUnique.mockResolvedValueOnce(null);

        // STEP 2: Send seats array containing duplicate seatNumber (1 appears twice)
        const res = await request(app)
            .post('/train')
            .set('x-user-id', USER_ID)
            .send({
                ...TRAIN_PAYLOAD,
                seats: [
                    { seatNumber: 1, seatType: 'LOWER', price: 1800 },
                    { seatNumber: 2, seatType: 'MIDDLE', price: 1650 },
                    { seatNumber: 1, seatType: 'UPPER', price: 1500 },
                ],
            });

        // STEP 3: Verify 400 error, no DB create, and no Kafka message published
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Duplicate seat numbers are not allowed');
        expect(db.client.train.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 400 BadRequestError when seats array is empty or required fields are missing', async () => {
        // STEP 1: Send empty seats array
        const emptySeatsRes = await request(app)
            .post('/train')
            .set('x-user-id', USER_ID)
            .send({ ...TRAIN_PAYLOAD, seats: [] });

        expect(emptySeatsRes.status).toBe(400);
        expect(emptySeatsRes.body.message).toBe('At least one seat is required');

        // STEP 2: Send missing trainName
        const missingFieldRes = await request(app)
            .post('/train')
            .set('x-user-id', USER_ID)
            .send({ trainNumber: '12951', coachName: 'AC', seats: TRAIN_PAYLOAD.seats });

        expect(missingFieldRes.status).toBe(400);
        expect(missingFieldRes.body.message).toBe('Missing required fields: trainName');
        expect(db.client.train.findUnique).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 401 UnauthorizedError when x-user-id header is missing', async () => {
        // STEP 1: Hit /train without x-user-id header (bypassing api-gateway)
        const res = await request(app).post('/train').send(TRAIN_PAYLOAD);

        // STEP 2: Verify getUserContext blocks request with 401
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('User context missing');
        expect(db.client.train.findUnique).not.toHaveBeenCalled();
    });
});
