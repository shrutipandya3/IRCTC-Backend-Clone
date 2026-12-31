// routes/index.js
import express from 'express';
import userRoutes from './user.routes.js';
import adminRoutes from './admin.routes.js';
import searchRoutes from './search.routes.js';

const router = express.Router();

router.use('/users', userRoutes); // /api/users/...
router.use('/admin', adminRoutes); // /api/admin/...
router.use('/search', searchRoutes); // /api/search/...

export default router;
