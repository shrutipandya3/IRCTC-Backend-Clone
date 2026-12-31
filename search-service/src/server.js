import app from './app.js';
import { config } from './config/config.js';
import logger from './config/logger.js';
import { client as esClient, initIndices } from './config/elasticsearch.js';
import searchConsumer from './kafka/consumer/search.consumer.js';

let server;
let isShuttingDown = false;

async function start() {
    try {
        // 1. Initialize Elasticsearch indices before consuming Kafka events or serving HTTP requests
        await initIndices();

        // 2. Connect Kafka consumer and subscribe to admin-service topics
        await searchConsumer.start();

        // 3. Start HTTP server so api-gateway can proxy /api/search/* requests
        server = app.listen(config.port, () => {
            logger.info(`Search service running on port ${config.port} in ${config.env} mode`);
        });
    } catch (err) {
        logger.error(`Failed to start search service: ${err.message}`);
        await Promise.allSettled([searchConsumer.stop(), esClient.close()]);
        process.exit(1);
    }
}

async function shutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info(`${signal} received, shutting down search service...`);

    // safety net: force exit if shutdown hangs
    setTimeout(() => {
        logger.error('Shutdown timed out, forcing exit');
        process.exit(1);
    }, 10_000).unref();

    const closeConnections = async () => {
        const results = await Promise.allSettled([
            searchConsumer.stop(),
            esClient.close(),
        ]);

        const failed = results.filter((r) => r.status === 'rejected');
        if (failed.length > 0) {
            failed.forEach((r) =>
                logger.error(`Error during shutdown: ${r.reason?.message || r.reason}`)
            );
            process.exit(1);
        }

        process.exit(0);
    };

    // Stop accepting new HTTP requests and wait for in-flight ones before closing Kafka/ES
    if (server) {
        server.close(closeConnections);
    } else {
        await closeConnections();
    }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start();
