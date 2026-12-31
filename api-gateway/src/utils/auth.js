// 1. Import required modules (crypto for jti, jsonwebtoken, app config, and custom errors)
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config/config.js';
import { UnauthorizedError } from './error.js';

// 2. Generate a short-lived access token containing userId
export const generateAccessToken = (userId) =>
    jwt.sign({ userId }, config.jwt.accessSecret, {
        expiresIn: config.jwt.accessTokenExp,
    });

// 3. Generate a long-lived refresh token containing userId and a unique jti
export const generateRefreshToken = (userId) => {
    const jti = crypto.randomUUID();
    return jwt.sign({ userId, jti }, config.jwt.refreshSecret, {
        expiresIn: config.jwt.refreshTokenExp,
    });
};

// 4. Shared helper to verify a JWT and wrap invalid/expired errors cleanly
const verifyToken = (token, secret, tokenType) => {
    try {
        return jwt.verify(token, secret);
    } catch {
        throw new UnauthorizedError(`Invalid or expired ${tokenType}`);
    }
};

// 5. Verify an access token and return its decoded payload
export const verifyAccessToken = (token) =>
    verifyToken(token, config.jwt.accessSecret, 'access token');

// 6. Verify a refresh token and return its decoded payload
export const verifyRefreshToken = (token) =>
    verifyToken(token, config.jwt.refreshSecret, 'refresh token');
