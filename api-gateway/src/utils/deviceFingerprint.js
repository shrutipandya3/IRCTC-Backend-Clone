// 1. Import crypto module to hash device attributes into a deterministic deviceId
import crypto from 'crypto';

// 2. Build a device fingerprint from user-agent, IP address, and accept header
export const getDeviceFingerprint = (req) => {
    // 2a. Extract user-agent, ip, and accept from incoming request
    const userAgent = req.headers['user-agent'] || '';
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '';
    const accept = req.headers['accept'] || '';

    // 2b. Create a SHA-256 hash so raw request headers are never stored directly
    return crypto
        .createHash('sha256')
        .update(`${userAgent}|${ip}|${accept}`)
        .digest('hex');
};
