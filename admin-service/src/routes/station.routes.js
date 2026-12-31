import { Router } from 'express';
import { getUserContext } from '../middleware/auth.middleware.js';
import * as stationController from '../controllers/station.controller.js';

const router = Router();

// REST best practice: HTTP POST on the resource (/station) means "create", so keep path as '/'
// POST /station
router.post('/', getUserContext, stationController.createStation);

export default router;
