import { Router } from 'express';
import { getUserContext } from '../middleware/auth.middleware.js';
import * as trainController from '../controllers/train.controller.js';

const router = Router();

// Mounted under /train/route -> POST /train/route
router.post('/', getUserContext, trainController.createRoute);

export default router;
