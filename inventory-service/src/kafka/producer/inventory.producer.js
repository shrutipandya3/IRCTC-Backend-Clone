import { producer, connectProducer, INVENTORY_TOPICS } from '../../config/kafka.js';
import logger from '../../config/logger.js';
import { AppError, BadRequestError } from '../../utils/error.js';

export { INVENTORY_TOPICS };

const MAX_PUBLISH_RETRIES = 3;
const RETRY_DELAY_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class InventoryProducer {
    static #instance = null;

    constructor() {
        if (InventoryProducer.#instance) {
            throw new Error(
                'Use InventoryProducer.getInstance() instead of new InventoryProducer()'
            );
        }
        this.producer = producer;
        InventoryProducer.#instance = this;
    }

    static getInstance() {
        if (!InventoryProducer.#instance) {
            new InventoryProducer();
        }
        return InventoryProducer.#instance;
    }

    // 1. Ensure the shared Kafka producer is connected (connection state is tracked in config/kafka.js)
    async initialize() {
        await connectProducer();
    }

    // 2. Publish a Kafka message with retry + backoff so transient broker errors do not drop availability updates
    async sendMessage(topic, key, value, headers = {}) {
        // 2a. Reject invalid publish calls immediately rather than retrying them
        if (!topic || value === undefined) {
            throw new BadRequestError('Kafka topic and message value are required');
        }

        // 2b. Connect producer if not already connected
        await this.initialize();

        const messageKey = key ? String(key) : `${topic}-${Date.now()}`;
        let lastError;

        // 2c. Attempt to publish up to MAX_PUBLISH_RETRIES times with linear backoff
        for (let attempt = 1; attempt <= MAX_PUBLISH_RETRIES; attempt++) {
            try {
                const result = await this.producer.send({
                    topic,
                    messages: [
                        {
                            key: messageKey,
                            value: JSON.stringify(value),
                            headers,
                            timestamp: Date.now().toString(),
                        },
                    ],
                });

                logger.info(
                    `Kafka message sent topic=${topic} key=${messageKey} partition=${result?.[0]?.partition ?? 'n/a'} offset=${result?.[0]?.baseOffset ?? 'n/a'}`
                );
                return result;
            } catch (err) {
                lastError = err;
                logger.error(
                    `Failed to send Kafka message topic=${topic} key=${messageKey} attempt=${attempt}/${MAX_PUBLISH_RETRIES} error=${err.message}`
                );
                if (attempt < MAX_PUBLISH_RETRIES) {
                    await sleep(RETRY_DELAY_MS * attempt);
                }
            }
        }

        // 2d. All retries exhausted -> log and wrap in 502 Bad Gateway AppError
        logger.error(
            `All ${MAX_PUBLISH_RETRIES} publish attempts failed topic=${topic} key=${messageKey}`
        );
        throw new AppError(
            `Failed to publish Kafka inventory event to ${topic}: ${lastError?.message}`,
            502
        );
    }

    // 3. Publish SEAT_AVAILABILITY_UPDATED event (accepts either an options object or positional arguments)
    async publishSeatAvailabilityUpdated(
        scheduleIdOrPayload,
        trainIdArg,
        availableArg,
        lockedArg,
        bookedArg
    ) {
        const { scheduleId, trainId, available, locked, booked } =
            typeof scheduleIdOrPayload === 'object' && scheduleIdOrPayload !== null
                ? scheduleIdOrPayload
                : {
                      scheduleId: scheduleIdOrPayload,
                      trainId: trainIdArg,
                      available: availableArg,
                      locked: lockedArg,
                      booked: bookedArg,
                  };

        // 3a. Validate required availability identifiers and counts
        if (!scheduleId || !trainId) {
            throw new BadRequestError(
                'scheduleId and trainId are required to publish SEAT_AVAILABILITY_UPDATED event'
            );
        }

        // 3b. Build consistent event envelope (eventType, data, timestamp) and key by schedule-<id>
        const payload = {
            eventType: 'SEAT_AVAILABILITY_UPDATED',
            data: {
                scheduleId,
                trainId,
                available,
                locked,
                booked,
            },
            timestamp: new Date().toISOString(),
        };

        return this.sendMessage(
            INVENTORY_TOPICS.SEAT_AVAILABILITY_UPDATED,
            `schedule-${scheduleId}`,
            payload
        );
    }
}

export const inventoryProducer = InventoryProducer.getInstance();
export default inventoryProducer;
