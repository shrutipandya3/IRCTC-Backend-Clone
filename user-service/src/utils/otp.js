import crypto from 'crypto';
import otpGenerator from 'otp-generator';
import { config } from '../config/config.js';
import { redis } from '../config/redis.js';
import { TooManyRequestsError } from './error.js';

// Shortcut: the actual node-redis client lives on redis.client
const client = redis.client;

// 7. hmacFor: one-way hash of the OTP, "locked" with a secret key from env.
//    The email is mixed in, so the same OTP for two emails gives different hashes.
export const hmacFor = (email, otp) =>
    crypto
        .createHmac('sha256', config.otp.hmacSecret)
        .update(`${email}:${otp}`)
        .digest('hex');

export const generateAndStoreOtp = async (meta) => {
    // 1. Rate-limit key: one counter per email
    const rateKey = `otp:rate:${meta.email}`;

    // 2. How many OTPs were already sent this hour? (Redis returns a string or null)
    const sentCount = Number(await client.get(rateKey)) || 0;

    // 3. Block if the hourly limit is reached
    if (sentCount >= config.otp.rateMaxPerHour) {
        throw new TooManyRequestsError('Too many OTP requests. Please try again after an hour');
    }

    // 4. Generate a 6-digit, numeric-only OTP
    const otp = otpGenerator.generate(6, {
        digits: true,
        lowerCaseAlphabets: false,
        upperCaseAlphabets: false,
        specialChars: false,
    });

    // 5. Random, unguessable session id
    const otpSessionId = crypto.randomUUID();

    // 6. Hash the OTP (the plain OTP is never stored)
    const hashedOtp = hmacFor(meta.email, otp);

    // 8. Store the session in Redis: key = otp:session:<id>, value = JSON of meta + hashedOtp
    //    EX = auto-delete after OTP expiry time (seconds)
    await client.set(
        `otp:session:${otpSessionId}`,
        JSON.stringify({ meta, hashedOtp }),
        { EX: config.otp.expiryMinutes * 60 }
    );

    // 9. Increment the rate counter; start the 1-hour window only on the first send
    const newCount = await client.incr(rateKey);
    if (newCount === 1) {
        await client.expire(rateKey, 60 * 60);
    }

    // 10. Plain otp goes to the email, otpSessionId goes to the cookie
    return { otp, otpSessionId };
};

export const verifyOtp = async ({ otp, otpSessionId }) => {
    const sessionKey = `otp:session:${otpSessionId}`;

    // 1. Fetch OTP session from Redis; if missing or expired, return null
    const rawSession = await client.get(sessionKey);
    if (!rawSession) {
        return null;
    }

    // 2. Extract hashedOtp and meta from the stored session
    const { meta, hashedOtp } = JSON.parse(rawSession);
    const attemptKey = `otp:attempts:${meta.email}`;
    const rateKey = `otp:rate:${meta.email}`;

    // 3. Check current verification attempt count in Redis
    const attemptCount = Number(await client.get(attemptKey)) || 0;

    // 4. Block if max verification attempts have been reached
    if (attemptCount >= config.otp.maxVerifyAttempts) {
        throw new TooManyRequestsError('Too many invalid OTP attempts. Please try again later');
    }

    // 5. Hash the user-provided OTP with the same hmacFor helper
    const candidateHash = hmacFor(meta.email, String(otp).trim());

    // 6. Compare both hashes in constant time using crypto.timingSafeEqual
    const storedBuffer = Buffer.from(hashedOtp, 'hex');
    const candidateBuffer = Buffer.from(candidateHash, 'hex');
    const isMatch =
        storedBuffer.length === candidateBuffer.length &&
        crypto.timingSafeEqual(storedBuffer, candidateBuffer);

    if (isMatch) {
        // 7. On match, remove session, attempts, and rate-limit keys from Redis
        await client.del([sessionKey, attemptKey, rateKey]);
        return meta;
    }

    // 8. On mismatch, increment attempt counter and align its expiry with the OTP session TTL
    await client.incr(attemptKey);
    const sessionTtl = await client.ttl(sessionKey);
    await client.expire(
        attemptKey,
        sessionTtl > 0 ? sessionTtl : config.otp.expiryMinutes * 60
    );

    return null;
};