import dotenv from 'dotenv';

dotenv.config();

const requiredVars = ['KAFKA_BROKER', 'BREVO_API_KEY', 'BREVO_FROM_EMAIL'];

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
        clientId: (process.env.KAFKA_CLIENT_ID || 'notification-service').trim(),
        broker: (process.env.KAFKA_BROKER || 'localhost:9092').trim(),
        brokers: parseList(process.env.KAFKA_BROKER || 'localhost:9092'),
        groupId: (process.env.KAFKA_GROUP_ID || 'notification-service-group').trim(),
    },
    brevo: {
        apiKey: process.env.BREVO_API_KEY,
        fromEmail: process.env.BREVO_FROM_EMAIL,
        fromName: process.env.BREVO_FROM_NAME || 'IRCTC',
    },
    otp: {
        expiryMinutes: Number(process.env.OTP_EXPIRY_MINUTES) || 10,
    },
});
