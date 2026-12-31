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
const redisHost = process.env.REDIS_HOST || 'localhost';
const redisPort = Number(process.env.REDIS_PORT) || 6379;
const redisPassword = process.env.REDIS_PASSWORD;

const redisUrl =
    process.env.REDIS_URL ||
    `redis://${redisPassword ? `:${encodeURIComponent(redisPassword)}@` : ''}${redisHost}:${redisPort}`;

// Rate limit window: MINUTES from .env (default 15), converted to milliseconds
const rateLimitWindowMs = (Number(process.env.MINUTES) || 15) * 60 * 1000;

export const config = Object.freeze({
    env: nodeEnv,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
    port: Number(process.env.PORT) || 5000,
    logLevel: process.env.LOG_LEVEL || 'info',
    redis: {
        host: redisHost,
        port: redisPort,
        password: redisPassword,
        url: redisUrl,
    },
    cors: {
        allowedOrigins: parseList(process.env.ALLOWED_ORIGINS),
    },
    jwt: {
        accessSecret: process.env.JWT_ACCESS_SECRET,
        refreshSecret: process.env.JWT_REFRESH_SECRET,
        accessTokenExp: process.env.ACCESS_TOKEN_EXP || '15m',
        refreshTokenExp: process.env.REFRESH_TOKEN_EXP || '7d',
        accessTokenExpSec: Number(process.env.ACCESS_TOKEN_EXP_SEC) || 900,
        refreshTokenExpSec: Number(process.env.REFRESH_TOKEN_EXP_SEC) || 604800,
    },
    circuitBreaker: {
        threshold: Number(process.env.CIRCUIT_BREAKER_THRESHOLD) || 5,
        timeoutMs: Number(process.env.CIRCUIT_BREAKER_TIMEOUT_MS) || 60000,
    },
    services: {
        userService: { url: process.env.USER_SERVICE_URL },
        searchService: { url: process.env.SEARCH_SERVICE_URL },
        adminService: { url: process.env.ADMIN_SERVICE_URL },
    },
    rateLimit: {
        auth: { windowMs: rateLimitWindowMs, max: Number(process.env.RATE_LIMIT_AUTH_MAX) || 10 },
        public: { windowMs: rateLimitWindowMs, max: Number(process.env.RATE_LIMIT_PUBLIC_MAX) || 100 },
        private: { windowMs: rateLimitWindowMs, max: Number(process.env.RATE_LIMIT_PRIVATE_MAX) || 300 },
    },
});
