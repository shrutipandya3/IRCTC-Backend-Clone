import { consumer, dlqProducer, connectConsumer, disconnectConsumer } from '../../config/kafka.js';
import logger from '../../config/logger.js';
import {
    indexStation,
    handleTrainCreated,
    indexTrainRoute,
    indexTrainSchedule,
} from '../../services/search.service.js';
import { AppError, BadRequestError } from '../../utils/error.js';

export const ADMIN_TOPICS = Object.freeze({
    STATION_CREATED: 'admin.station.created',
    TRAIN_CREATED: 'admin.train.created',
    ROUTE_CREATED: 'admin.route.created',
    SCHEDULE_CREATED: 'admin.schedule.created',
});

export const SEARCH_DLQ_TOPIC = 'search.events.dlq';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SearchConsumer {
    static #instance = null;

    constructor() {
        if (SearchConsumer.#instance) {
            throw new Error('Use SearchConsumer.getInstance() instead of new SearchConsumer()');
        }
        SearchConsumer.#instance = this;
    }

    static getInstance() {
        if (!SearchConsumer.#instance) {
            new SearchConsumer();
        }
        return SearchConsumer.#instance;
    }

    async start() {
        // 1. Connect Kafka consumer and DLQ producer
        await connectConsumer();

        // 2. Subscribe to all admin-service topics
        await consumer.subscribe({
            topics: Object.values(ADMIN_TOPICS),
            fromBeginning: false,
        });

        // 3. Process incoming Kafka messages
        await consumer.run({
            eachMessage: async ({ topic, partition, message }) => {
                const rawValue = message.value?.toString();
                const messageKey = message.key?.toString() || 'unknown';
                logger.info(
                    `Kafka message received topic=${topic} partition=${partition} offset=${message.offset}`
                );

                let payload;
                try {
                    if (!rawValue) {
                        throw new BadRequestError('Empty Kafka message payload');
                    }
                    payload = JSON.parse(rawValue);
                } catch (err) {
                    logger.error(
                        `Invalid Kafka message payload topic=${topic} offset=${message.offset} error=${err.message}`
                    );
                    await this.sendToDeadLetter(
                        { rawValue: rawValue ?? null },
                        { topic, key: messageKey },
                        err
                    );
                    return;
                }

                await this.handleMessage(topic, payload, messageKey);
            },
        });

        logger.info('Search consumer started');
    }

    async stop() {
        await disconnectConsumer();
    }

    async handleMessage(topic, payload, key = 'unknown') {
        const eventData = payload?.data ?? payload;

        switch (topic) {
            case ADMIN_TOPICS.STATION_CREATED:
                return this.executeWithRetry(
                    () => indexStation(eventData),
                    { topic, key, payload }
                );
            case ADMIN_TOPICS.TRAIN_CREATED:
                return this.executeWithRetry(
                    () => handleTrainCreated(eventData),
                    { topic, key, payload }
                );
            case ADMIN_TOPICS.ROUTE_CREATED:
                return this.executeWithRetry(
                    () => indexTrainRoute(eventData),
                    { topic, key, payload }
                );
            case ADMIN_TOPICS.SCHEDULE_CREATED:
                return this.executeWithRetry(
                    () => indexTrainSchedule(eventData),
                    { topic, key, payload }
                );
            default:
                logger.warn(`Unknown Kafka topic received topic=${topic}`);
        }
    }

    // 1 initial attempt + 3 retries, waiting 1s, 2s, 4s between them
    async executeWithRetry(handler, meta, maxRetries = 3) {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                await handler();
                logger.info(`Processed event topic=${meta.topic} key=${meta.key} attempt=${attempt + 1}`);
                return;
            } catch (err) {
                logger.error(
                    `Event processing failed topic=${meta.topic} key=${meta.key} attempt=${attempt + 1} error=${err.message}`
                );

                // Do not retry non-retryable 4xx validation errors (e.g., BadRequestError)
                const isNonRetryable = err instanceof BadRequestError;
                if (isNonRetryable || attempt === maxRetries) {
                    await this.sendToDeadLetter(meta.payload, meta, err);
                    return;
                }

                await sleep(1000 * 2 ** attempt); // exponential backoff
            }
        }
    }

    async sendToDeadLetter(payload, meta, err) {
        try {
            await dlqProducer.send({
                topic: SEARCH_DLQ_TOPIC,
                messages: [
                    {
                        key: meta.key || 'unknown',
                        value: JSON.stringify({
                            originalTopic: meta.topic,
                            payload,
                            error: err.message,
                            failedAt: new Date().toISOString(),
                        }),
                    },
                ],
            });
            logger.error(`Moved message to DLQ topic=${SEARCH_DLQ_TOPIC} key=${meta.key}`);
        } catch (dlqErr) {
            logger.error(
                `Failed to publish to DLQ topic=${SEARCH_DLQ_TOPIC} key=${meta.key} error=${dlqErr.message}`
            );
            throw new AppError(`Dead-letter publish failed: ${dlqErr.message}`, 502);
        }
    }
}

export const searchConsumer = SearchConsumer.getInstance();
export default searchConsumer;
