// routes/admin.routes.js
import express from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { privateLimiter } from '../middleware/rateLimiter.middleware.js';
import { createProxy } from '../services/proxy.js';

const router = express.Router();
const adminProxy = createProxy('adminService');

// REST best practice: POST /api/admin/station (proxy strips /api/admin -> /station on admin-service)
router.post('/station', privateLimiter, requireAuth, adminProxy);

// REST best practice: POST /api/admin/train (proxy strips /api/admin -> /train on admin-service)
router.post('/train', privateLimiter, requireAuth, adminProxy);

// POST /api/admin/train/route (proxy strips /api/admin -> /train/route on admin-service)
router.post('/train/route', privateLimiter, requireAuth, adminProxy);

// POST /api/admin/train/schedule (proxy strips /api/admin -> /train/schedule on admin-service)
router.post('/train/schedule', privateLimiter, requireAuth, adminProxy);

// PATCH /api/admin/train/schedule/:scheduleId/cancel (proxy strips /api/admin -> /train/schedule/:scheduleId/cancel on admin-service)
router.patch('/train/schedule/:scheduleId/cancel', privateLimiter, requireAuth, adminProxy);

// GET /api/admin/train/:trainId (proxy strips /api/admin -> /train/:trainId on admin-service)
router.get('/train/:trainId', privateLimiter, requireAuth, adminProxy);

export default router;
