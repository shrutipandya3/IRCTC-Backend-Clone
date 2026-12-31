import dotenv from 'dotenv';

dotenv.config();

const requiredVars = ['KAFKA_BROKER', 'ELASTICSEARCH_URL'];

for (const key of requiredVars) {
    if (!process.env[key]) {
        console.error(`❌ Missing required environment variable: ${key}`);
        process.exit(1);
    }
}

const parseList = (raw) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed.map((item) => String(item).trim()).filter(Boolean);
            }
        } catch {
            // Fall back to comma-separated format
        }
    }
    return trimmed
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
};

const nodeEnv = process.env.NODE_ENV || 'development';

export const config = Object.freeze({
    env: nodeEnv,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
    port: Number(process.env.PORT) || 5001,
    logLevel: process.env.LOG_LEVEL || 'info',
    kafka: {
        clientId: (process.env.KAFKA_CLIENT_ID || 'search-service').trim(),
        broker: (process.env.KAFKA_BROKER || 'localhost:9092').trim(),
        brokers: parseList(process.env.KAFKA_BROKER || 'localhost:9092'),
        groupId: (process.env.KAFKA_GROUP_ID || 'search-service-group').trim(),
    },
    elasticsearch: {
        url: (process.env.ELASTICSEARCH_URL || 'http://localhost:9200').trim(),
        stationIndex: (process.env.ELASTICSEARCH_STATION_INDEX || 'stations').trim(),
        trainIndex: (process.env.ELASTICSEARCH_TRAIN_INDEX || 'trains').trim(),
        numberOfShards: Number(process.env.ELASTICSEARCH_NUMBER_OF_SHARDS) || 1,
        numberOfReplicas:
            process.env.ELASTICSEARCH_NUMBER_OF_REPLICAS !== undefined &&
            process.env.ELASTICSEARCH_NUMBER_OF_REPLICAS !== ''
                ? Number(process.env.ELASTICSEARCH_NUMBER_OF_REPLICAS)
                : 0,
    },
});
