// routes/user.routes.js
import express from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { authLimiter, privateLimiter } from '../middleware/rateLimiter.middleware.js';
import { createProxy } from '../services/proxy.js';

const router = express.Router();
const userProxy = createProxy('userService');

// PUBLIC auth routes (/api/users/auth/...)
router.post('/auth/send-otp', authLimiter, userProxy);
router.post('/auth/verify-otp', authLimiter, userProxy);
router.post('/auth/login', authLimiter, userProxy);
router.post('/auth/refresh', authLimiter, userProxy);
router.post('/auth/google', authLimiter, userProxy);

// PRIVATE user routes (/api/users/...)
router.get('/user/get-profile', privateLimiter, requireAuth, userProxy);

export default router;
