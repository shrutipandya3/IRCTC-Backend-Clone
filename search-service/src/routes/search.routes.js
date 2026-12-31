import { Router } from 'express';
import * as searchController from '../controllers/search.controller.js';

const router = Router();

// Public search routes (proxied from api-gateway /api/search/...)
// POST /train
router.post('/train', searchController.searchTrains);

// GET /autoComplete?query=...
router.get('/autoComplete', searchController.autoComplete);

export default router;
