import prisma from '../config/prisma.js';
import notificationService, { NOTIFICATION_TYPES } from '../services/notificationService.js';
import fcmService from '../services/fcmService.js';
import { isPushToken, registerPhone, removePhone } from '../services/pushService.js';

/**
 * 1. Retrieve all notifications for the authenticated user
 */
export const getMyNotifications = async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const page = Math.max(1, Number(req.query.page) || 1);
    const skip = (page - 1) * limit;

    // Optional tab filter (same groups as the notifications page)
    const anyOf = (words) => ({ OR: words.map((w) => ({ type: { contains: w } })) });
    const FILTERS = {
      UNREAD: { isRead: false },
      BOOKINGS: anyOf(['BOOKING', 'PAYMENT', 'REFUND', 'EVENT_CANCELLED', 'EVENT_POSTPONED', 'EVENT_RESCHEDULED']),
      TRANSFERS: anyOf(['TRANSFER', 'RESALE', 'TICKET']),
      SECURITY: anyOf(['FRAUD', 'ORGANIZER', 'ABANDONED']),
    };
    const where = { userId, ...(FILTERS[req.query.filter] || {}) };

    const [notifications, total, allTotal, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId } }),
      prisma.notification.count({ where: { userId, isRead: false } }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        total, // in the chosen filter
        allTotal,
        unreadCount,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        notifications,
      },
    });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 2. Mark a single notification as read
 */
export const markNotificationAsRead = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const notification = await prisma.notification.findUnique({
      where: { id },
    });

    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notification not found' });
    }

    if (notification.userId !== userId && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const updated = await prisma.notification.update({
      where: { id },
      data: { isRead: true },
    });

    return res.status(200).json({
      success: true,
      message: 'Notification marked as read',
      data: { notification: updated },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 3. Mark all notifications as read
 */
export const markAllNotificationsAsRead = async (req, res) => {
  try {
    const userId = req.user.id;

    const updated = await prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });

    return res.status(200).json({
      success: true,
      message: `Marked ${updated.count} notifications as read`,
      data: { count: updated.count },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 4. Delete a notification
 */
export const deleteNotification = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    const notification = await prisma.notification.findUnique({
      where: { id },
    });

    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notification not found' });
    }

    if (notification.userId !== userId && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    await prisma.notification.delete({
      where: { id },
    });

    return res.status(200).json({
      success: true,
      message: 'Notification deleted successfully',
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 5. Register FCM Device Token for Push Notifications
 */
export const registerFCMToken = async (req, res) => {
  try {
    const { fcmToken } = req.body;
    const userId = req.user.id;

    if (!fcmToken) {
      return res.status(400).json({ success: false, message: 'fcmToken is required' });
    }

    const regResult = fcmService.registerDeviceToken(userId, fcmToken);

    await prisma.user.update({
      where: { id: userId },
      data: { pushNotifications: true },
    });

    return res.status(200).json({
      success: true,
      message: 'FCM device token registered successfully for push notifications',
      data: regResult,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 5b. Phone notifications: the app registers its Expo push token after sign-in and removes it at log out
 */
export const registerPushDevice = async (req, res) => {
  const { token, platform } = req.body || {};
  if (!isPushToken(token) || !['android', 'ios'].includes(platform)) {
    return res.status(400).json({ success: false, message: 'A valid push token and platform (android or ios) are required.' });
  }
  try {
    await registerPhone(prisma, req.user.id, { token, platform });
    return res.status(200).json({ success: true, message: 'This phone gets notifications now.' });
  } catch (error) {
    console.error('Error registering push device:', error);
    return res.status(500).json({ success: false, message: 'Could not register this phone for notifications.' });
  }
};

export const removePushDevice = async (req, res) => {
  const token = req.body?.token;
  if (!isPushToken(token)) return res.status(400).json({ success: false, message: 'A valid push token is required.' });
  try {
    await removePhone(prisma, req.user.id, token);
    return res.status(200).json({ success: true, message: 'This phone no longer gets notifications.' });
  } catch (error) {
    console.error('Error removing push device:', error);
    return res.status(500).json({ success: false, message: 'Could not remove this phone.' });
  }
};

/**
 * 6. Send Test / Simulated Multi-Channel Notification
 */
export const sendTestNotification = async (req, res) => {
  try {
    const { type, title, message, data, targetUserId, sendEmail = true, sendPush = true } = req.body;
    // Only an admin may send a test to someone else: it reaches their inbox and their phone
    if (targetUserId && targetUserId !== req.user.id && req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ success: false, message: 'You can only send a test notification to yourself.' });
    }
    const userId = targetUserId || req.user.id;

    const validTypes = Object.values(NOTIFICATION_TYPES);
    if (type && !validTypes.includes(type)) {
      return res.status(400).json({
        success: false,
        message: `Invalid notification type '${type}'. Allowed types: ${validTypes.join(', ')}`,
      });
    }

    const result = await notificationService.dispatchNotification({
      userId,
      type: type || NOTIFICATION_TYPES.BOOKING_CONFIRMATION,
      title: title || '🎟️ Notification Dispatch Test',
      message: message || 'This is a test notification across in-app, Nodemailer email, FCM push, and Socket.io.',
      data: data || { testField: 'Verified multi-channel delivery' },
      sendEmail: Boolean(sendEmail),
      sendPush: Boolean(sendPush),
    });

    return res.status(200).json({
      success: true,
      message: 'Multi-channel notification dispatched successfully!',
      data: result,
    });
  } catch (error) {
    console.error('Error dispatching test notification:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 7. Live Preview Nodemailer HTML Email in Browser
 */
export const previewEmailHTML = async (req, res) => {
  try {
    const { type = 'BOOKING_CONFIRMATION' } = req.query;
    const { default: emailService } = await import('../services/emailService.js');
    
    const html = emailService.generateEmailHTML({
      type,
      title: '🎟️ Booking Confirmed: PSL 2026 Final (Lahore Qalandars vs Karachi Kings)',
      message: 'Your payment was successful and your digital ticket has been minted onto Polygon Amoy blockchain.',
      data: {
        orderId: 'ORD-9821',
        event: 'PSL 2026 Final (Gaddafi Stadium, Lahore)',
        seats: 'VIP Enclosure Row 4, Seat #12, #13',
        amount: 'PKR 7,000 (Via JazzCash)',
        nftTokenId: '#1042',
        blockchainStatus: 'Minted on Polygon Amoy (Chain 80002)',
      },
    });

    res.setHeader('Content-Type', 'text/html');
    return res.send(html);
  } catch (error) {
    return res.status(500).send(`Failed to generate email preview: ${error.message}`);
  }
};
