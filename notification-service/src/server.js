import { config } from './config/config.js';
import logger from './config/logger.js';
import emailConsumer from './kafka/consumer/email.consumer.js';

let isShuttingDown = false;

async function start() {
    try {
        await emailConsumer.start();
        logger.info(`Notification service running in ${config.env} mode`);
    } catch (err) {
        logger.error(`Failed to start notification service: ${err.message}`);
        await Promise.allSettled([emailConsumer.stop()]);
        process.exit(1);
    }
}

async function shutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info(`${signal} received, shutting down notification service...`);

    // safety net: force exit if shutdown hangs
    setTimeout(() => {
        logger.error('Shutdown timed out, forcing exit');
        process.exit(1);
    }, 10_000).unref();

    const results = await Promise.allSettled([emailConsumer.stop()]);

    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length > 0) {
        failed.forEach((r) =>
            logger.error(`Error during shutdown: ${r.reason?.message || r.reason}`)
        );
        process.exit(1);
    }

    process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start();
