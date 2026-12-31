import { producer, connectProducer, ADMIN_TOPICS } from '../../config/kafka.js';
import logger from '../../config/logger.js';
import { AppError, BadRequestError } from '../../utils/error.js';

export { ADMIN_TOPICS };

export class AdminProducer {
    static #instance = null;

    constructor() {
        if (AdminProducer.#instance) {
            throw new Error('Use AdminProducer.getInstance() instead of new AdminProducer()');
        }
        this.producer = producer;
        AdminProducer.#instance = this;
    }

    static getInstance() {
        if (!AdminProducer.#instance) {
            new AdminProducer();
        }
        return AdminProducer.#instance;
    }

    // 1. Ensure the shared Kafka producer is connected (connection state is tracked in config/kafka.js)
    async initialize() {
        await connectProducer();
    }

    // 2. Shared event builder so entity-created publishers stay consistent
    async publishEntityEvent(topic, key, eventType, data) {
        const payload = {
            eventType,
            data,
            timestamp: new Date().toISOString(),
        };

        return this.sendMessage(topic, key, payload);
    }

    // 3. Publish STATION_CREATED event keyed by station-<id> so events for the same station stay ordered
    async publishStationCreated(station) {
        if (!station?.id) {
            throw new BadRequestError('Station with a valid id is required to publish STATION_CREATED event');
        }

        return this.publishEntityEvent(
            ADMIN_TOPICS.STATION_CREATED,
            `station-${station.id}`,
            'STATION_CREATED',
            station
        );
    }

    // 4. Publish TRAIN_CREATED event keyed by train-<id> so events for the same train stay ordered
    async publishTrainCreated(train) {
        if (!train?.id) {
            throw new BadRequestError('Train with a valid id is required to publish TRAIN_CREATED event');
        }

        return this.publishEntityEvent(
            ADMIN_TOPICS.TRAIN_CREATED,
            `train-${train.id}`,
            'TRAIN_CREATED',
            train
        );
    }

    // 5. Publish ROUTE_CREATED event with both route and trainWithSeats data
    async publishRouteCreated(route, trainWithSeats) {
        if (!route?.id || !trainWithSeats?.id) {
            throw new BadRequestError(
                'Valid route and trainWithSeats are required to publish ROUTE_CREATED event'
            );
        }

        return this.publishEntityEvent(
            ADMIN_TOPICS.ROUTE_CREATED,
            `route-${route.id}`,
            'ROUTE_CREATED',
            { route, train: trainWithSeats }
        );
    }

    // 6. Publish SCHEDULE_CREATED event with train, seats, route, routeStations, and schedule data
    async publishScheduleCreated(eventPayload) {
        if (!eventPayload?.schedule?.id) {
            throw new BadRequestError(
                'Schedule payload with a valid schedule.id is required to publish SCHEDULE_CREATED event'
            );
        }

        return this.publishEntityEvent(
            ADMIN_TOPICS.SCHEDULE_CREATED,
            `schedule-${eventPayload.schedule.id}`,
            'SCHEDULE_CREATED',
            eventPayload
        );
    }

    // 7. Publish SCHEDULE_CANCELLED event keyed by schedule-<id>
    async publishScheduleCancelled(schedule) {
        if (!schedule?.id) {
            throw new BadRequestError(
                'Schedule with a valid id is required to publish SCHEDULE_CANCELLED event'
            );
        }

        return this.publishEntityEvent(
            ADMIN_TOPICS.SCHEDULE_CANCELLED,
            `schedule-${schedule.id}`,
            'SCHEDULE_CANCELLED',
            schedule
        );
    }

    // 8. Shared Kafka publish helper with logging and AppError wrapping
    async sendMessage(topic, key, value) {
        if (!topic || value === undefined) {
            throw new BadRequestError('Kafka topic and message value are required');
        }

        try {
            await this.initialize();

            const message = {
                topic,
                messages: [
                    {
                        key: key ? String(key) : null,
                        value: JSON.stringify(value),
                        timestamp: Date.now().toString(),
                    },
                ],
            };

            const result = await this.producer.send(message);

            logger.info(
                `Kafka message sent topic=${topic} key=${key ?? 'n/a'} partition=${result?.[0]?.partition ?? 'n/a'} offset=${result?.[0]?.baseOffset ?? 'n/a'}`
            );

            return result;
        } catch (err) {
            if (err instanceof AppError) {
                throw err;
            }
            logger.error(`Kafka send failed topic=${topic} key=${key ?? 'n/a'} error=${err.message}`);
            throw new AppError(`Failed to publish Kafka admin event: ${err.message}`, 502);
        }
    }
}

export const adminProducer = AdminProducer.getInstance();
export default adminProducer;
