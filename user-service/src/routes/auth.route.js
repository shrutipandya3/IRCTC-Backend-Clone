import { Router } from 'express';
import * as authController from '../controllers/auth.controller.js';

const router = Router();

// POST /api/auth/send-otp
router.post('/send-otp', authController.sendOTP);

// POST /api/auth/verify-otp
router.post('/verify-otp', authController.verifyOtp);

// POST /api/auth/login
router.post('/login', authController.login);

// POST /api/auth/refresh
router.post('/refresh', authController.rotateRefreshToken);

// POST /api/auth/google
router.post('/google', authController.verifyGoogleIdToken);

export default router;