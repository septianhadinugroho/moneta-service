import { Router } from 'express';
import { getDashboardStats, getDashboardSummary } from '../controllers/dashboardController.js';
import { generateMonthlyAiInsight } from '../controllers/aiController.js';
import { authenticateToken } from '../middlewares/authMiddleware.js';
import { aiRateLimiter } from '../middlewares/rateLimiter.js';

const router = Router();
router.use(authenticateToken);

router.get('/summary', getDashboardSummary);
router.get('/stats', getDashboardStats);
router.post('/ai-insight', aiRateLimiter, generateMonthlyAiInsight);

export default router;