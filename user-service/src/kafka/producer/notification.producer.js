import { producer, connectProducer } from '../../config/kafka.js';
import { config } from '../../config/config.js';
import logger from '../../config/logger.js';
import { AppError, BadRequestError } from '../../utils/error.js';

// Central list of Kafka topics used for notifications, so topic names are never hardcoded as strings elsewhere.
// Object.freeze prevents accidental modification at runtime, and consumers can import the same constants
export const NOTIFICATION_TOPICS = Object.freeze({
    OTP: 'notification.email.otp',         // OTP emails (login, signup verification, password reset)
    WELCOME: 'notification.email.welcome', // welcome email sent after a user registers
});

// Producer-side wrapper for notification events: the API only publishes an event to Kafka,
// and a separate consumer service sends the actual email. This keeps API responses fast
// and means a slow or failing email provider never blocks the request
export class NotificationProducer {
    // Holds the single instance (Singleton pattern); '#' makes it truly private to the class
    static #instance = null;

    constructor() {
        // 1. Block direct creation of a second instance, so every module shares one producer wrapper
        if (NotificationProducer.#instance) {
            throw new Error('Use NotificationProducer.getInstance() instead of new NotificationProducer()');
        }
        // 2. Reuse the shared Kafka producer from config/kafka.js (no new connection is created here)
        this.producer = producer;
        NotificationProducer.#instance = this;
    }

    // Single entry point to get the instance, creating it lazily on first use
    static getInstance() {
        if (!NotificationProducer.#instance) {
            new NotificationProducer();
        }
        return NotificationProducer.#instance;
    }

    // Ensure the shared Kafka producer is connected (connection state is tracked in config/kafka.js)
    async initialize() {
        await connectProducer();
    }

    // Publish an OTP email event. Supports two call styles for convenience:
    //   sendOtpEmail('a@b.com', '123456', 10)  OR  sendOtpEmail({ email, name, otp, ttlMinutes })
    async sendOtpEmail(emailOrPayload, otp, ttlMinutes = config.otp.expiryMinutes) {
        // 1. Normalize both call styles into one payload shape, so the consumer always receives the same structure
        //    (accepts 'to' as an alias for 'email', and falls back to the default OTP expiry from config)
        const payload =
            typeof emailOrPayload === 'object' && emailOrPayload !== null
                ? {
                      email: emailOrPayload.email || emailOrPayload.to,
                      name: emailOrPayload.name,
                      otp: emailOrPayload.otp,
                      ttlMinutes: emailOrPayload.ttlMinutes ?? config.otp.expiryMinutes,
                  }
                : { email: emailOrPayload, otp, ttlMinutes };

        // 2. Validate before publishing, so a bad event never reaches Kafka and the caller gets a clear 400 error
        if (!payload.email || !payload.otp) {
            throw new BadRequestError('Recipient email and OTP are required to publish OTP event');
        }

        // 3. Publish to the OTP topic, using email as the message key
        return this.sendMessage(NOTIFICATION_TOPICS.OTP, payload.email, payload);
    }

    // Publish a welcome email event. Supports two call styles:
    //   sendWelcomeEmail('a@b.com', 'Ravi')  OR  sendWelcomeEmail({ email, name })
    async sendWelcomeEmail(emailOrPayload, name) {
        // 1. Normalize both call styles into one payload shape (same idea as sendOtpEmail)
        const payload =
            typeof emailOrPayload === 'object' && emailOrPayload !== null
                ? {
                      email: emailOrPayload.email || emailOrPayload.to,
                      name: emailOrPayload.name,
                  }
                : { email: emailOrPayload, name };

        // 2. Validate: only email is mandatory, because the template can fall back to a generic greeting without a name
        if (!payload.email) {
            throw new BadRequestError('Recipient email is required to publish welcome event');
        }

        // 3. Publish to the welcome topic, using email as the message key
        return this.sendMessage(NOTIFICATION_TOPICS.WELCOME, payload.email, payload);
    }

    // Low-level publisher used by all the methods above: validates input, ensures connection,
    // sends the message and handles errors in one place
    async sendMessage(topic, key, value) {
        // 1. Basic guard: a message cannot be sent without a topic or a value
        if (!topic || value === undefined) {
            throw new BadRequestError('Kafka topic and message value are required');
        }

        try {
            // 2. Make sure the producer is connected (no-op if already connected), so callers never have to think about it
            await this.initialize();

            // 3. Build the Kafka message:
            //    - key: messages with the same key go to the same partition, so events for one user stay in order
            //    - value: Kafka only accepts strings/buffers, so the payload is serialized to JSON
            //    - timestamp: records when the event was created (in ms, as a string)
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

            // 4. Send and wait for the broker's acknowledgement
            const result = await this.producer.send(message);

            // 5. Log partition and offset, which helps trace a specific message when debugging
            logger.info(
                `Kafka message sent topic=${topic} key=${key ?? 'n/a'} partition=${result?.[0]?.partition ?? 'n/a'} offset=${result?.[0]?.baseOffset ?? 'n/a'}`
            );

            return result;
        } catch (err) {
            // 6. Errors already wrapped as AppError (e.g. connection failure from connectProducer) pass through unchanged,
            //    so their original status code is preserved
            if (err instanceof AppError) {
                throw err;
            }
            // 7. Any other error (broker unreachable, send timeout, etc.): log details, then throw 502 (Bad Gateway)
            //    because the failure came from an upstream system (Kafka), not from this API itself
            logger.error(`Kafka send failed topic=${topic} key=${key ?? 'n/a'} error=${err.message}`);
            throw new AppError(`Failed to publish Kafka notification: ${err.message}`, 502);
        }
    }
}

// Export a ready-to-use singleton, so other files can simply import it instead of calling getInstance()
export const notificationProducer = NotificationProducer.getInstance();
export default notificationProducer;