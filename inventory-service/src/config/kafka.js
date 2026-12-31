import { Kafka } from 'kafkajs';
import { config } from './config.js';
import logger from './logger.js';
import { AppError } from '../utils/error.js';

export const INVENTORY_TOPICS = Object.freeze({
    SEAT_AVAILABILITY_UPDATED: 'inventory.seat.availability.updated',
    DLQ: 'inventory.events.dlq',
});

// Single shared Kafka client for the whole app: brokers and clientId come from config
const kafka = new Kafka({
    clientId: config.kafka.clientId,
    brokers: config.kafka.brokers,
});

// Shared producer instance: one long-lived producer is reused by every module that publishes events,
// instead of opening a new connection per message (which is slow and wasteful)
export const producer = kafka.producer({
    allowAutoTopicCreation: true, // create topic on first send, so no manual topic setup is needed in dev
    transactionTimeout: 30000,    // max time (ms) a transaction may stay open before the broker aborts it
    idempotent: true,             // broker de-duplicates retried sends, so a network retry never creates duplicate messages
    maxInFlightRequests: 1,       // only one unacknowledged request at a time, which keeps message ordering safe when retries happen
    retry: { retries: 5 },        // retry transient failures (broker restart, leader election) up to 5 times before giving up
});

// groupId: Kafka tracks how far this group has read per topic so restarts resume cleanly
export const consumer = kafka.consumer({ groupId: config.kafka.groupId });

// Dedicated producer used only to push failed messages into the dead-letter topic (DLQ)
export const dlqProducer = kafka.producer();

// Local flag tracking the connection state, so connect/disconnect calls are safe to repeat (idempotent helpers)
let isConnected = false;
let isConsumerConnected = false;
let isDlqProducerConnected = false;

// Keep the flag in sync with the real connection state: kafkajs emits these events
// on initial connect and also on automatic reconnects or unexpected drops
producer.on(producer.events.CONNECT, () => {
    isConnected = true;
});

producer.on(producer.events.DISCONNECT, () => {
    isConnected = false;
});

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

// Pre-create all inventory topics at startup and wait for partition leaders to be elected,
// preventing "This server is not the leader for that topic-partition" on the first publish
const ensureTopicsExist = async () => {
    const admin = kafka.admin();
    try {
        await admin.connect();
        const topicNames = Object.values(INVENTORY_TOPICS);
        await admin.createTopics({
            waitForLeaders: true,
            topics: topicNames.map((topic) => ({
                topic,
                numPartitions: 1,
                replicationFactor: 1,
            })),
        });
        logger.info(`Kafka inventory topics ready: ${topicNames.join(', ')}`);
    } finally {
        await admin.disconnect().catch(() => {});
    }
};

// Connect the producer once at app startup, before any message is published
export const connectProducer = async () => {
    // 1. Already connected → nothing to do, avoids a duplicate connect() call
    if (isConnected) return;

    try {
        // 2. Ensure all inventory topics exist with an elected partition leader
        await ensureTopicsExist();

        // 3. Open the connection to the Kafka brokers
        await producer.connect();
        isConnected = true;
        logger.info('Kafka producer connected');
    } catch (err) {
        // 4. Log the raw error for debugging, then throw an AppError with 503 (Service Unavailable)
        //    so the caller (e.g. server bootstrap) knows a dependency is down and can fail fast
        logger.error(`Failed to connect Kafka producer: ${err.message}`);
        throw new AppError(`Kafka producer connection failed: ${err.message}`, 503);
    }
};

// Disconnect the producer during graceful shutdown (e.g. SIGTERM), so buffered messages are flushed
// and the broker connection is closed cleanly
export const disconnectProducer = async () => {
    // 1. Not connected → nothing to close, safe to call multiple times
    if (!isConnected) return;

    try {
        // 2. Flush pending messages and close the connection
        await producer.disconnect();
        isConnected = false;
        logger.info('Kafka producer disconnected');
    } catch (err) {
        // 3. Log and rethrow as a 500, because a failed disconnect is an internal problem, not a dependency outage
        logger.error(`Failed to disconnect Kafka producer: ${err.message}`);
        throw new AppError(`Kafka producer disconnection failed: ${err.message}`, 500);
    }
};

// Connect Kafka consumer and DLQ producer once at app startup
export const connectConsumer = async () => {
    try {
        await ensureTopicsExist();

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

// Disconnect Kafka consumer and DLQ producer cleanly during graceful shutdown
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