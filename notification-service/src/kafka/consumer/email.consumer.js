import { consumer, dlqProducer, connectConsumer, disconnectConsumer } from '../../config/kafka.js';
import { config } from '../../config/config.js';
import logger from '../../config/logger.js';
import { sendEmail, getOtpTemplate, getWelcomeTemplate } from '../../services/email.service.js';
import { AppError, BadRequestError } from '../../utils/error.js';

export const EMAIL_TOPICS = Object.freeze({
    OTP: 'notification.email.otp',
    WELCOME: 'notification.email.welcome',
    DLQ: 'notification.email.dlq',
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class EmailConsumer {
    static #instance = null;

    constructor() {
        if (EmailConsumer.#instance) {
            throw new Error('Use EmailConsumer.getInstance() instead of new EmailConsumer()');
        }
        EmailConsumer.#instance = this;
    }

    static getInstance() {
        if (!EmailConsumer.#instance) {
            new EmailConsumer();
        }
        return EmailConsumer.#instance;
    }

    async start() {
        await connectConsumer();

        await consumer.subscribe({
            topics: [EMAIL_TOPICS.OTP, EMAIL_TOPICS.WELCOME],
            fromBeginning: false,
        });

        await consumer.run({
            eachMessage: async ({ topic, partition, message }) => {
                const rawValue = message.value?.toString();
                logger.info(
                    `Kafka message received topic=${topic} partition=${partition} offset=${message.offset}`
                );

                let data;
                try {
                    if (!rawValue) {
                        throw new BadRequestError('Empty Kafka message payload');
                    }
                    data = JSON.parse(rawValue);
                } catch (err) {
                    logger.error(
                        `Invalid Kafka message payload topic=${topic} offset=${message.offset} error=${err.message}`
                    );
                    await this.sendToDeadLetter(
                        { rawValue: rawValue ?? null },
                        { topic, email: message.key?.toString() || 'unknown' },
                        err
                    );
                    return;
                }

                await this.handleMessage(topic, data);
            },
        });

        logger.info('Email consumer started');
    }

    async stop() {
        await disconnectConsumer();
    }

    async handleMessage(topic, data) {
        switch (topic) {
            case EMAIL_TOPICS.OTP:
                return this.handleOtpEmail(data);
            case EMAIL_TOPICS.WELCOME:
                return this.handleWelcomeEmail(data);
            default:
                logger.warn(`Unknown Kafka topic received topic=${topic}`);
        }
    }

    async handleOtpEmail({ email, to, name, firstName, otp, ttlMinutes = config.otp.expiryMinutes }) {
        const recipient = email || to;
        const recipientName = name || firstName;

        if (!recipient || !otp) {
            const err = new BadRequestError('Missing email or otp in OTP event payload');
            await this.sendToDeadLetter(
                { email: recipient, name: recipientName },
                { topic: EMAIL_TOPICS.OTP, email: recipient || 'unknown' },
                err
            );
            return;
        }

        const template = getOtpTemplate({ name: recipientName, otp, ttlMinutes });
        await this.sendWithRetry(
            { to: recipient, name: recipientName, ...template },
            { topic: EMAIL_TOPICS.OTP, email: recipient }
        );
    }

    async handleWelcomeEmail({ email, to, name, firstName }) {
        const recipient = email || to;
        const recipientName = name || firstName;

        if (!recipient) {
            const err = new BadRequestError('Missing email in welcome event payload');
            await this.sendToDeadLetter(
                { email: recipient, name: recipientName },
                { topic: EMAIL_TOPICS.WELCOME, email: 'unknown' },
                err
            );
            return;
        }

        const template = getWelcomeTemplate({ name: recipientName });
        await this.sendWithRetry(
            { to: recipient, name: recipientName, ...template },
            { topic: EMAIL_TOPICS.WELCOME, email: recipient }
        );
    }

    // 1 initial attempt + 3 retries, waiting 1s, 2s, 4s between them
    async sendWithRetry(mailPayload, meta, maxRetries = 3) {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                await sendEmail(mailPayload);
                logger.info(`Email delivered to=${mailPayload.to} attempt=${attempt + 1}`);
                return;
            } catch (err) {
                logger.error(
                    `Email send failed to=${mailPayload.to} attempt=${attempt + 1} error=${err.message}`
                );

                // Do not retry non-retryable 4xx validation errors (e.g., BadRequestError)
                const isNonRetryable = err instanceof BadRequestError;
                if (isNonRetryable || attempt === maxRetries) {
                    await this.sendToDeadLetter(mailPayload, meta, err);
                    return;
                }

                await sleep(1000 * 2 ** attempt); // exponential backoff
            }
        }
    }

    async sendToDeadLetter(payload, meta, err) {
        try {
            await dlqProducer.send({
                topic: EMAIL_TOPICS.DLQ,
                messages: [
                    {
                        key: meta.email || 'unknown',
                        value: JSON.stringify({
                            originalTopic: meta.topic,
                            payload,
                            error: err.message,
                            failedAt: new Date().toISOString(),
                        }),
                    },
                ],
            });
            logger.error(`Moved message to DLQ topic=${EMAIL_TOPICS.DLQ} to=${meta.email}`);
        } catch (dlqErr) {
            logger.error(
                `Failed to publish to DLQ topic=${EMAIL_TOPICS.DLQ} to=${meta.email} error=${dlqErr.message}`
            );
            throw new AppError(`Dead-letter publish failed: ${dlqErr.message}`, 502);
        }
    }
}

export const emailConsumer = EmailConsumer.getInstance();
export default emailConsumer;
