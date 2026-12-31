import { Router } from 'express';
import { getUserContext } from '../middleware/auth.middleware.js';
import * as userController from '../controllers/user.controller.js';

const router = Router();

// GET /api/users/get-profile (private route protected by getUserContext)
router.get('/get-profile', getUserContext, userController.getProfile);

export default router;
