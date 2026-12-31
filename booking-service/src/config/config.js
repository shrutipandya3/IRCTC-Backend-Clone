import dotenv from 'dotenv';

dotenv.config();

const requiredVars = ['ALLOWED_ORIGINS'];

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
const dbHost = process.env.POSTGRES_HOST || 'localhost';
const dbPort = Number(process.env.POSTGRES_PORT) || 5432;
const dbUser = process.env.POSTGRES_USER;
const dbPassword = process.env.POSTGRES_PASSWORD;
const dbName = process.env.POSTGRES_DB;
const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisPassword = process.env.REDIS_PASSWORD;

const dbUrl =
    process.env.DATABASE_URL ||
    `postgresql://${encodeURIComponent(dbUser)}:${encodeURIComponent(dbPassword)}@${dbHost}:${dbPort}/${encodeURIComponent(dbName)}`;

const redisUrl =
    process.env.REDIS_URL ||
    `redis://${redisPassword ? `:${encodeURIComponent(redisPassword)}@` : ''}${redisHost}:${redisPort}`;

export const config = Object.freeze({
    env: nodeEnv,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
    port: Number(process.env.PORT) || 5004,
    logLevel: process.env.LOG_LEVEL || 'info',
    db: {
        user: dbUser,
        password: dbPassword,
        name: dbName,
        host: dbHost,
        port: dbPort,
        url: dbUrl,
    },
    redis: {
        host: redisHost,
        port: redisPort,
        password: redisPassword,
        url: redisUrl,
    },
    cors: {
        allowedOrigins: parseList(process.env.ALLOWED_ORIGINS),
    },
    kafka: {
        clientId: (process.env.KAFKA_CLIENT_ID || 'booking-service').trim(),
        broker: (process.env.KAFKA_BROKER || 'localhost:9092').trim(),
        brokers: parseList(process.env.KAFKA_BROKER || 'localhost:9092'),
    },
    booking: {
        bookingTtlSeconds: Number(process.env.BOOKING_TTL_SECONDS) || 600,
        lockTtlSeconds: Number(process.env.LOCK_TTL_SECONDS) || 600,
        idempotencyClaimTtlMs: Number(process.env.IDEMPOTENCY_CLAIM_TTL_MS) || 120000,
    },
});