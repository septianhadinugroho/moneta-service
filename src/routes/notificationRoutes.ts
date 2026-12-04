import { Router } from 'express';
import { authenticateToken } from '../middlewares/authMiddleware.js';
import {
  getNotificationPreferences,
  getVapidKey,
  sendTestNotification,
  subscribePush,
  unsubscribePush,
  updateNotificationPreferences,
} from '../controllers/notificationController.js';

const router = Router();
router.use(authenticateToken);

router.get('/vapid-public-key', getVapidKey);
router.get('/preferences', getNotificationPreferences);
router.put('/preferences', updateNotificationPreferences);
router.post('/subscribe', subscribePush);
router.post('/unsubscribe', unsubscribePush);
router.post('/test', sendTestNotification);

export default router;
