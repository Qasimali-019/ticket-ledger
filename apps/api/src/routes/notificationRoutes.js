import { Router } from 'express';
import { requireAuth } from '../middlewares/auth.js';
import {
  getMyNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotification,
  registerFCMToken,
  registerPushDevice,
  removePushDevice,
  sendTestNotification,
  previewEmailHTML,
} from '../controllers/notificationController.js';

const router = Router();

// Public route to view generated Nodemailer HTML email in browser
router.get('/preview-email', previewEmailHTML);

// All other notification routes require authentication
router.use(requireAuth);

router.get('/', getMyNotifications);
router.post('/push-device', registerPushDevice);
router.delete('/push-device', removePushDevice); // before /:id
router.patch('/read-all', markAllNotificationsAsRead);
router.patch('/:id/read', markNotificationAsRead);
router.delete('/:id', deleteNotification);
router.post('/fcm-token', registerFCMToken);
router.post('/test', sendTestNotification);

export default router;
