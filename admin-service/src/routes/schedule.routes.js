import { Router } from 'express';
import { getUserContext } from '../middleware/auth.middleware.js';
import * as scheduleController from '../controllers/schedule.controller.js';

const router = Router();

// Mounted under /train/schedule -> POST /train/schedule
router.post('/', getUserContext, scheduleController.createSchedule);

// PATCH /train/schedule/:scheduleId/cancel -> cancel an existing schedule
router.patch('/:scheduleId/cancel', getUserContext, scheduleController.cancelSchedule);

export default router;
