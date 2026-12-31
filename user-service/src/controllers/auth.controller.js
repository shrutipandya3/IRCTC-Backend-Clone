import { asyncHandler } from '../utils/asyncHandler.js';
import { BadRequestError, UnauthorizedError } from '../utils/error.js';
import { config } from '../config/config.js';
import { getDeviceFingerprint } from '../utils/deviceFingerprint.js';
import * as authService from '../services/auth.service.js';

const setAuthCookies = (res, { accessToken, refreshToken }) => {
    const baseCookieOptions = {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'strict',
    };

    res.cookie('accessToken', accessToken, {
        ...baseCookieOptions,
        maxAge: config.jwt.accessTokenExpSec * 1000,
    });

    res.cookie('refreshToken', refreshToken, {
        ...baseCookieOptions,
        maxAge: config.jwt.refreshTokenExpSec * 1000,
    });
};

export const sendOTP = asyncHandler(async (req, res) => {
    // 1. Extract fields (names match the DB: firstName, lastName).
    //    Email is trimmed and lowercased so A@x.com and a@x.com are treated as one user.
    const { firstName, lastName, password, confirmPassword } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    // 2. All fields are required. Report exactly which ones are missing
    const fields = { firstName, lastName, email, password, confirmPassword };
    const missing = Object.keys(fields).filter((key) => !fields[key]);
    if (missing.length > 0) {
        throw new BadRequestError(`Missing required fields: ${missing.join(', ')}`);
    }

    // 3. password and confirmPassword must match
    if (password !== confirmPassword) {
        throw new BadRequestError('Password and confirm password do not match');
    }

    // 4. Service does the real work and returns otpSessionId
    const otpSessionId = await authService.sendOTP({ firstName, lastName, email, password });

    // 5. Put otpSessionId in a cookie
    res.cookie('otpSessionId', otpSessionId, {
        httpOnly: true,                // JavaScript in the browser cannot read it
        secure: config.isProduction,   // HTTPS only in production
        sameSite: 'strict',            // see note below
        maxAge: config.otp.expiryMinutes * 60 * 1000,
    });

    // 6. Respond
    res.status(200).json({ status: 'success', message: 'OTP sent successfully' });
});

export const verifyOtp = asyncHandler(async (req, res) => {
    // 1. Extract otp from request body and otpSessionId from cookies
    const otp = req.body?.otp;
    const otpSessionId = req.cookies?.otpSessionId;

    // 2. Ensure both otp and otpSessionId are provided
    const fields = { otp, otpSessionId };
    const missing = Object.keys(fields).filter((key) => !fields[key]);
    if (missing.length > 0) {
        throw new BadRequestError(`Missing required fields: ${missing.join(', ')}`);
    }

    // 3. Verify OTP and create user via authService
    const user = await authService.verifyOtp({
        otp: String(otp).trim(),
        otpSessionId,
    });

    // 4. Clear the temporary OTP session cookie now that verification succeeded
    res.clearCookie('otpSessionId', {
        httpOnly: true,
        secure: config.isProduction,
        sameSite: 'strict',
    });

    // 5. Respond with 201 and created user (without password)
    res.status(201).json({
        status: 'success',
        message: 'Email verified and user created successfully',
        data: user,
    });
});

export const login = asyncHandler(async (req, res) => {
    // 1. Extract email and password from req.body (normalize email)
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;

    // 2. If email or password is missing, throw BadRequestError
    const fields = { email, password };
    const missing = Object.keys(fields).filter((key) => !fields[key]);
    if (missing.length > 0) {
        throw new BadRequestError(`Missing required fields: ${missing.join(', ')}`);
    }

    // 3. Get deviceId from getDeviceFingerprint(req)
    const deviceId = getDeviceFingerprint(req);

    // 4. Call authService.login with email, password, and deviceId
    const { accessToken, refreshToken, loggedInUser } = await authService.login({
        email,
        password,
        deviceId,
    });

    // 5. Set accessToken and refreshToken in HTTP-only cookies
    setAuthCookies(res, { accessToken, refreshToken });

    // 6. Send response with status, message, and data: loggedInUser
    res.status(200).json({
        status: 'success',
        message: 'Logged in successfully',
        data: loggedInUser,
    });
});

export const rotateRefreshToken = asyncHandler(async (req, res) => {
    // 1. Fetch refreshToken from cookie
    const refreshToken = req.cookies?.refreshToken;

    // 2. If not found, throw UnauthorizedError
    if (!refreshToken) {
        throw new UnauthorizedError('Refresh token missing');
    }

    // 3. Extract deviceId using getDeviceFingerprint
    const deviceId = getDeviceFingerprint(req);

    // 4. Call authService.rotateRefreshToken with deviceId and refreshToken
    const { accessToken, refreshToken: newRefreshToken } = await authService.rotateRefreshToken({
        deviceId,
        refreshToken,
    });

    // 5. Send new accessToken and refreshToken in HTTP-only cookies
    setAuthCookies(res, { accessToken, refreshToken: newRefreshToken });

    // 6. Respond with success
    res.status(200).json({
        status: 'success',
        message: 'Tokens refreshed successfully',
    });
});

export const verifyGoogleIdToken = asyncHandler(async (req, res) => {
    // 1. Fetch idToken from req.body
    const idToken = req.body?.idToken;

    // 2. If idToken is missing, throw BadRequestError
    if (!idToken) {
        throw new BadRequestError('Google idToken is required');
    }

    // 3. Extract deviceId using getDeviceFingerprint
    const deviceId = getDeviceFingerprint(req);

    // 4. Call authService.verifyGoogleIdToken with idToken and deviceId
    const { accessToken, refreshToken, loggedInUser } = await authService.verifyGoogleIdToken({
        idToken,
        deviceId,
    });

    // 5. Set accessToken and refreshToken in HTTP-only cookies
    setAuthCookies(res, { accessToken, refreshToken });

    // 6. Send response with status, message, and data: loggedInUser
    res.status(200).json({
        status: 'success',
        message: 'Logged in with Google successfully',
        data: loggedInUser,
    });
});