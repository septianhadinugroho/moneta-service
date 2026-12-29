import { Router } from 'express';
import { authenticateToken } from '../middlewares/authMiddleware.js';
import {
  deleteNotification,
  deleteReadNotifications,
  getNotificationPreferences,
  getNotifications,
  getUnreadCount,
  getVapidKey,
  markAllNotificationsRead,
  markNotificationRead,
  sendTestNotification,
  subscribePush,
  unsubscribePush,
  updateNotificationPreferences,
} from '../controllers/notificationController.js';

const router = Router();
router.use(authenticateToken);

router.get('/', getNotifications);
router.get('/unread-count', getUnreadCount);
router.patch('/read-all', markAllNotificationsRead);
router.patch('/:id/read', markNotificationRead);
router.delete('/read', deleteReadNotifications);
router.delete('/:id', deleteNotification);

router.get('/vapid-public-key', getVapidKey);
router.get('/preferences', getNotificationPreferences);
router.put('/preferences', updateNotificationPreferences);
router.post('/subscribe', subscribePush);
router.post('/unsubscribe', unsubscribePush);
router.post('/test', sendTestNotification);

export default router;
