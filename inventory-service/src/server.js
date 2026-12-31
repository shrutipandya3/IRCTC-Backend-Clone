import { config } from './config/config.js';
import { db } from './config/prisma.js';
import { redis } from './config/redis.js';
import { connectProducer, disconnectProducer } from './config/kafka.js';
import inventoryConsumer from './kafka/consumer/inventory.consumer.js';

let server;
let isShuttingDown = false;

async function start() {
    try {
        await db.connect();
        console.log('Database connected');

        await redis.connect();
        console.log('Redis connected');

        await connectProducer();
        await inventoryConsumer.start();
    } catch (err) {
        console.error('Failed to start server:', err);
        await Promise.allSettled([
            db.disconnect(),
            redis.disconnect(),
            disconnectProducer(),
            inventoryConsumer.stop(),
        ]);
        process.exit(1);
    }
}

async function shutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`${signal} received, shutting down...`);

    // safety net: force exit if shutdown hangs
    setTimeout(() => {
        console.error('Shutdown timed out, forcing exit');
        process.exit(1);
    }, 10_000).unref();

    const closeConnections = async () => {
        const results = await Promise.allSettled([
            db.disconnect().then(() => console.log('Database disconnected')),
            redis.disconnect().then(() => console.log('Redis disconnected')),
            disconnectProducer(),
            inventoryConsumer.stop(),
        ]);

        const failed = results.filter((r) => r.status === 'rejected');
        if (failed.length > 0) {
            failed.forEach((r) => console.error('Error during shutdown:', r.reason));
            process.exit(1);
        }

        process.exit(0);
    };

    // 1. stop accepting new requests, wait for in-flight ones to finish
    if (server) {
        server.close(closeConnections);
    } else {
        await closeConnections();
    }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start();