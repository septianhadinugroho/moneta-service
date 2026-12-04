import { Router } from 'express';
import { getDashboardStats, getDashboardSummary } from '../controllers/dashboardController.js';
import { authenticateToken } from '../middlewares/authMiddleware.js';

const router = Router();
router.use(authenticateToken);

router.get('/summary', getDashboardSummary);
router.get('/stats', getDashboardStats);

export default router;