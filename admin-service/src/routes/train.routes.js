import { Router } from 'express';
import { getUserContext } from '../middleware/auth.middleware.js';
import * as trainController from '../controllers/train.controller.js';
import routeRoutes from './route.routes.js';
import scheduleRoutes from './schedule.routes.js';

const router = Router();

// REST best practice: HTTP POST on the resource (/train) means "create", so keep path as '/'
// POST /train
router.post('/', getUserContext, trainController.createTrain);

// Mount /train/route sub-routes
router.use('/route', routeRoutes);

// Mount /train/schedule sub-routes (before /:trainId)
router.use('/schedule', scheduleRoutes);

// GET /train/:trainId - fetch train details by id
router.get('/:trainId', getUserContext, trainController.getTrainById);

export default router;
