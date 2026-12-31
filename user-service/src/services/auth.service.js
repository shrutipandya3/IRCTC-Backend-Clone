import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../config/config.js';
import { db } from '../config/prisma.js';
import { redis } from '../config/redis.js';
import {
    BadRequestError,
    ConflictError,
    ForbiddenError,
    UnauthorizedError,
} from '../utils/error.js';
import { generateAndStoreOtp, verifyOtp as verifyStoredOtp } from '../utils/otp.js';
import notificationProducer from '../kafka/producer/notification.producer.js';
import {
    generateAccessToken,
    generateRefreshToken,
    verifyRefreshToken,
} from '../utils/auth.js';

const SALT_ROUNDS = 10;
const googleClient = new OAuth2Client(config.google.clientId);

// Shared helper to issue JWTs, persist refresh jti + user details in Redis, and return safe user data
const createAuthSession = async (user, deviceId) => {
    // 1. Generate access token and refresh token
    const accessToken = generateAccessToken(user.id);
    const refreshToken = generateRefreshToken(user.id);

    // 2. Extract jti from refresh token using jwt.decode
    const decodedRefresh = jwt.decode(refreshToken);
    const jti = decodedRefresh?.jti;

    // 3. Store jti in Redis per user and device (instead of storing the raw/hashed refresh token)
    await redis.client.set(
        `auth:refresh:${user.id}:${deviceId}`,
        jti,
        { EX: config.jwt.refreshTokenExpSec }
    );

    // 4. Remove password before caching and returning user details
    const { password: _password, ...loggedInUser } = user;

    // 5. Store user details in Redis with refresh token TTL
    await redis.client.set(
        `user:${user.id}`,
        JSON.stringify(loggedInUser),
        { EX: config.jwt.refreshTokenExpSec }
    );

    // 6. Return accessToken, refreshToken, and loggedInUser
    return { accessToken, refreshToken, loggedInUser };
};

export const sendOTP = async ({ firstName, lastName, email, password }) => {
    // 1. Does a user with this email already exist? (email is @unique in your schema)
    const existingUser = await db.client.user.findUnique({ where: { email } });
    if (existingUser) {
        throw new ConflictError('User already exists with this email');
    }

    // 2. Hash the password with bcrypt
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // 3. Keep signup data in a meta object. It sits in Redis until the OTP is verified.
    //    Keys match the Prisma User model (password column gets hashedPassword later)
    const meta = { firstName, lastName, email, hashedPassword };

    // 4. Generate the OTP and store it in Redis
    const { otp, otpSessionId } = await generateAndStoreOtp(meta);

    // 5. Publish OTP email event to Kafka
    await notificationProducer.sendOtpEmail({
        email,
        name: firstName,
        otp,
        ttlMinutes: config.otp.expiryMinutes,
    });

    // 6. Return the session id so the controller can set it in the cookie
    return otpSessionId;
};

export const verifyOtp = async ({ otp, otpSessionId }) => {
    // 1. Verify OTP against Redis session and get stored signup metadata
    const meta = await verifyStoredOtp({ otp, otpSessionId });

    // 2. If session is missing/expired or OTP did not match, reject request
    if (!meta) {
        throw new BadRequestError('Invalid or expired OTP');
    }

    // 3. Guard against duplicate registration before inserting into Postgres
    const existingUser = await db.client.user.findUnique({ where: { email: meta.email } });
    if (existingUser) {
        throw new ConflictError('User already exists with this email');
    }

    // 4. Create the verified user in Postgres (exclude password from returned fields)
    const user = await db.client.user.create({
        data: {
            firstName: meta.firstName,
            lastName: meta.lastName,
            email: meta.email,
            password: meta.hashedPassword,
            emailVerified: true,
        },
        select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            emailVerified: true,
            createdAt: true,
            updatedAt: true,
        },
    });

    // 5. Publish welcome / email-verified event to Kafka
    await notificationProducer.sendWelcomeEmail({
        email: user.email,
        name: user.firstName,
    });

    // 6. Return the created user
    return user;
};

export const login = async ({ email, password, deviceId }) => {
    // 1. Check if user with this email exists (if not, throw BadRequestError)
    const user = await db.client.user.findUnique({ where: { email } });
    if (!user) {
        throw new BadRequestError('Invalid email or password');
    }

    // 2. Ensure the user's email is verified before logging in
    if (!user.emailVerified) {
        throw new BadRequestError('Please verify your email before logging in');
    }

    // 3. Compare passwords using bcrypt (if password is missing or does not match, throw BadRequestError)
    if (!user.password) {
        throw new BadRequestError('Invalid email or password');
    }
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
        throw new BadRequestError('Invalid email or password');
    }

    // 4. Generate tokens, store jti and user details in Redis, and return session data
    return createAuthSession(user, deviceId);
};

export const rotateRefreshToken = async ({ deviceId, refreshToken }) => {
    // 1. Verify the refresh token signature/expiry and extract its payload
    const payload = verifyRefreshToken(refreshToken);

    // 2. Extract userId and jti from the decoded payload
    const { userId, jti } = payload;
    const refreshKey = `auth:refresh:${userId}:${deviceId}`;

    // 3. Fetch the stored jti from Redis for this user and device (if missing, throw ForbiddenError)
    const storedJti = await redis.client.get(refreshKey);
    if (!storedJti) {
        throw new ForbiddenError('Refresh session not found or expired');
    }

    // 4. Compare stored jti with token jti (if mismatched, possible token reuse: delete key & throw ForbiddenError)
    if (storedJti !== jti) {
        await redis.client.del(refreshKey);
        throw new ForbiddenError('Invalid refresh token');
    }

    // 5. Generate new access and refresh tokens
    const accessToken = generateAccessToken(userId);
    const newRefreshToken = generateRefreshToken(userId);

    // 6. Extract the new jti from the rotated refresh token and store it in Redis
    const decodedNewRefresh = jwt.decode(newRefreshToken);
    const newJti = decodedNewRefresh?.jti;

    await redis.client.set(refreshKey, newJti, {
        EX: config.jwt.refreshTokenExpSec,
    });

    // 7. Return the newly generated access and refresh tokens
    return { accessToken, refreshToken: newRefreshToken };
};

// Shared helper for Google OAuth: look up by [provider, providerId] first, then by email (linking provider if found)
const findOrLinkGoogleUser = async (tx, googleUser) => {
    // 1. Check if AuthProvider already exists for this Google sub
    const existingProvider = await tx.authProvider.findUnique({
        where: {
            provider_providerId: {
                provider: googleUser.provider,
                providerId: googleUser.providerId,
            },
        },
        include: { user: true },
    });
    if (existingProvider) {
        return existingProvider.user;
    }

    // 2. Check if a User already exists with this email; if yes, link AuthProvider
    const existingUser = await tx.user.findUnique({
        where: { email: googleUser.email },
    });
    if (existingUser) {
        await tx.authProvider.create({
            data: {
                provider: googleUser.provider,
                providerId: googleUser.providerId,
                userId: existingUser.id,
            },
        });

        // Mark emailVerified true if it wasn't verified yet
        if (!existingUser.emailVerified && googleUser.emailVerified) {
            return tx.user.update({
                where: { id: existingUser.id },
                data: { emailVerified: true },
            });
        }

        return existingUser;
    }

    return null;
};

export const verifyGoogleIdToken = async ({ idToken, deviceId }) => {
    // 1. Verify Google ID token with GOOGLE_CLIENT_ID to get the auth ticket
    let ticket;
    try {
        ticket = await googleClient.verifyIdToken({
            idToken,
            audience: config.google.clientId,
        });
    } catch {
        throw new UnauthorizedError('Invalid or expired Google ID token');
    }

    // 2. Extract payload from the verified Google ticket
    const payload = ticket.getPayload();

    // 3. Ensure sub and email exist, and that Google has verified the email address
    if (!payload?.sub || !payload?.email) {
        throw new UnauthorizedError('Invalid Google token payload');
    }
    if (!payload.email_verified) {
        throw new UnauthorizedError('Google email address is not verified');
    }

    // 4. Build googleUser object with field names matching the User and AuthProvider models
    const googleUser = {
        provider: 'google',
        providerId: payload.sub,
        email: payload.email.trim().toLowerCase(),
        firstName: payload.given_name || payload.name || 'User',
        lastName: payload.family_name || '',
        emailVerified: Boolean(payload.email_verified),
    };

    // 5. Find or create user + AuthProvider inside a Postgres transaction.
    //    Catch P2002 (unique constraint race from concurrent requests) outside $transaction,
    //    because Postgres aborts the current transaction on constraint errors.
    let user;
    try {
        user = await db.client.$transaction(async (tx) => {
            // 5a-5b. Lookup by providerId (sub), then by email (linking AuthProvider if found)
            const existingUser = await findOrLinkGoogleUser(tx, googleUser);
            if (existingUser) {
                return existingUser;
            }

            // 5c. User does not exist in either table: create both User and AuthProvider
            return tx.user.create({
                data: {
                    firstName: googleUser.firstName,
                    lastName: googleUser.lastName,
                    email: googleUser.email,
                    emailVerified: googleUser.emailVerified,
                    authProviders: {
                        create: {
                            provider: googleUser.provider,
                            providerId: googleUser.providerId,
                        },
                    },
                },
            });
        });
    } catch (err) {
        // 5d. On P2002 (concurrent login/signup won the insert race), re-run the same lookup once
        if (err?.code === 'P2002') {
            user = await db.client.$transaction((tx) => findOrLinkGoogleUser(tx, googleUser));
            if (!user) {
                throw err;
            }
        } else {
            throw err;
        }
    }

    // 6. Generate tokens, store jti & user info in Redis, and return tokens + loggedInUser (same as login)
    return createAuthSession(user, deviceId);
};