import { Kafka } from 'kafkajs';
import { config } from './config.js';
import logger from './logger.js';
import { AppError } from '../utils/error.js';

const kafka = new Kafka({
    clientId: config.kafka.clientId,
    brokers: config.kafka.brokers,
});

// groupId: Kafka tracks how far this group has read per topic so restarts resume cleanly
export const consumer = kafka.consumer({ groupId: config.kafka.groupId });

// Dedicated producer used only to push failed messages into the dead-letter topic (DLQ)
export const dlqProducer = kafka.producer();

let isConsumerConnected = false;
let isDlqProducerConnected = false;

consumer.on(consumer.events.CONNECT, () => {
    isConsumerConnected = true;
});

consumer.on(consumer.events.DISCONNECT, () => {
    isConsumerConnected = false;
});

dlqProducer.on(dlqProducer.events.CONNECT, () => {
    isDlqProducerConnected = true;
});

dlqProducer.on(dlqProducer.events.DISCONNECT, () => {
    isDlqProducerConnected = false;
});

export const connectConsumer = async () => {
    try {
        if (!isConsumerConnected) {
            await consumer.connect();
            isConsumerConnected = true;
        }
        if (!isDlqProducerConnected) {
            await dlqProducer.connect();
            isDlqProducerConnected = true;
        }
        logger.info('Kafka consumer connected');
    } catch (err) {
        await Promise.allSettled([
            isConsumerConnected ? consumer.disconnect() : Promise.resolve(),
            isDlqProducerConnected ? dlqProducer.disconnect() : Promise.resolve(),
        ]);
        logger.error(`Failed to connect Kafka consumer: ${err.message}`);
        throw new AppError(`Kafka consumer connection failed: ${err.message}`, 503);
    }
};

export const disconnectConsumer = async () => {
    if (!isConsumerConnected && !isDlqProducerConnected) return;

    const results = await Promise.allSettled([
        isConsumerConnected ? consumer.disconnect() : Promise.resolve(),
        isDlqProducerConnected ? dlqProducer.disconnect() : Promise.resolve(),
    ]);

    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length > 0) {
        const message = failed.map((r) => r.reason?.message || 'Unknown error').join('; ');
        logger.error(`Failed to disconnect Kafka consumer: ${message}`);
        throw new AppError(`Kafka consumer disconnection failed: ${message}`, 500);
    }

    isConsumerConnected = false;
    isDlqProducerConnected = false;
    logger.info('Kafka consumer disconnected');
};
