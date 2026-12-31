// routes/search.routes.js
import express from 'express';
import { publicLimiter } from '../middleware/rateLimiter.middleware.js';
import { createProxy } from '../services/proxy.js';

const router = express.Router();
const searchProxy = createProxy('searchService');

// PUBLIC search routes (/api/search/...)
// POST /api/search/train (proxy strips /api/search -> /train on search-service)
router.post('/train', publicLimiter, searchProxy);

// GET /api/search/autoComplete?query=... (proxy strips /api/search -> /autoComplete on search-service)
router.get('/autoComplete', publicLimiter, searchProxy);

export default router;
