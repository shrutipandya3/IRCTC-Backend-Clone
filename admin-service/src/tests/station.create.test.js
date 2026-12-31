import { describe, test, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { db } from '../config/prisma.js';
import { producer, connectProducer } from '../config/kafka.js';
import { ADMIN_TOPICS } from '../kafka/producer/admin.producer.js';

// ---------------------------------------------------------------
// MOCKS (so the test never writes to real Postgres or requires a running Kafka broker)
// ---------------------------------------------------------------
// 1. Mock Prisma: control findUnique and create calls on the Station table
vi.mock('../config/prisma.js', () => ({
    db: {
        client: {
            station: {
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
const STATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const STATION_PAYLOAD = {
    name: 'Bangalore Station',
    code: 'BGLR',
    city: 'Bangalore',
    state: 'Karnatka',
};

const CREATED_STATION = {
    id: STATION_ID,
    ...STATION_PAYLOAD,
    createdAt: '2026-12-11T13:30:00.000Z',
    updatedAt: '2026-12-11T13:30:00.000Z',
};

beforeEach(() => {
    vi.clearAllMocks();
});

describe('POST /station (admin-service behind api-gateway)', () => {
    test('creates station in DB and publishes STATION_CREATED event to Kafka', async () => {
        // STEP 1: Pretend no station exists with code BGLR yet, and return the created row on insert
        db.client.station.findUnique.mockResolvedValueOnce(null);
        db.client.station.create.mockResolvedValueOnce(CREATED_STATION);

        // STEP 2: Hit admin-service /station (gateway forwards x-user-id after verifying login JWT)
        const res = await request(app)
            .post('/station')
            .set('x-user-id', USER_ID)
            .send(STATION_PAYLOAD);

        // STEP 3: Verify HTTP 201 response and returned station payload
        expect(res.status).toBe(201);
        expect(res.body.status).toBe('success');
        expect(res.body.message).toBe('Station created successfully');
        expect(res.body.data).toEqual(CREATED_STATION);

        // STEP 4: Verify DB checked for duplicate station code and inserted the station
        expect(db.client.station.findUnique).toHaveBeenCalledWith({
            where: { code: 'BGLR' },
        });
        expect(db.client.station.create).toHaveBeenCalledWith({
            data: {
                code: 'BGLR',
                name: 'Bangalore Station',
                city: 'Bangalore',
                state: 'Karnatka',
            },
        });

        // STEP 5: Verify AdminProducer connected and published STATION_CREATED to Kafka
        expect(connectProducer).toHaveBeenCalledTimes(1);
        expect(producer.send).toHaveBeenCalledTimes(1);

        const kafkaCall = producer.send.mock.calls[0][0];
        expect(kafkaCall.topic).toBe(ADMIN_TOPICS.STATION_CREATED); // 'admin.station.created'
        expect(kafkaCall.messages).toHaveLength(1);
        expect(kafkaCall.messages[0].key).toBe(`station-${STATION_ID}`);

        const publishedEvent = JSON.parse(kafkaCall.messages[0].value);
        expect(publishedEvent.eventType).toBe('STATION_CREATED');
        expect(publishedEvent.data).toEqual(CREATED_STATION);
        expect(publishedEvent.timestamp).toBeDefined();
    });

    test('returns 409 ConflictError when station code already exists and does not publish to Kafka', async () => {
        // STEP 1: Pretend a station with code BGLR is already in Postgres
        db.client.station.findUnique.mockResolvedValueOnce(CREATED_STATION);

        // STEP 2: Send create station request
        const res = await request(app)
            .post('/station')
            .set('x-user-id', USER_ID)
            .send(STATION_PAYLOAD);

        // STEP 3: Verify 409 conflict response, no DB create, and no Kafka message published
        expect(res.status).toBe(409);
        expect(res.body.message).toBe('Station already exists with code BGLR');
        expect(db.client.station.create).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 400 BadRequestError when required fields are missing', async () => {
        // STEP 1: Send incomplete body (missing city and state)
        const res = await request(app)
            .post('/station')
            .set('x-user-id', USER_ID)
            .send({ name: 'Bangalore Station', code: 'BGLR' });

        // STEP 2: Verify 400 validation error and no DB or Kafka calls
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Missing required fields: city, state');
        expect(db.client.station.findUnique).not.toHaveBeenCalled();
        expect(producer.send).not.toHaveBeenCalled();
    });

    test('returns 401 UnauthorizedError when x-user-id header is missing', async () => {
        // STEP 1: Hit /station without x-user-id header (bypassing api-gateway)
        const res = await request(app).post('/station').send(STATION_PAYLOAD);

        // STEP 2: Verify getUserContext blocks request with 401
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('User context missing');
        expect(db.client.station.findUnique).not.toHaveBeenCalled();
    });
});
