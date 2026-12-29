import { Response } from 'express';
import { NotificationType } from '@prisma/client';
import prisma from '../config/db.js';
import { AuthenticatedRequest } from '../middlewares/authMiddleware.js';
import {
  getVapidPublicKey,
  isPushConfigured,
  sendPushToUser,
} from '../services/pushService.js';
import { createAndEmitNotification } from '../services/notificationInboxService.js';
import { emitUnreadCountToUser } from '../services/socketService.js';

export const getVapidKey = async (_req: AuthenticatedRequest, res: Response): Promise<void> => {
  res.status(200).json({
    success: true,
    configured: isPushConfigured(),
    publicKey: getVapidPublicKey(),
  });
};

export const getNotificationPreferences = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  try {
    const [user, subscriptionCount] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { notifyTransactions: true, notifyBills: true, notifyBudgets: true },
      }),
      prisma.pushSubscription.count({ where: { userId } }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        notifyTransactions: user?.notifyTransactions ?? true,
        notifyBills: user?.notifyBills ?? true,
        notifyBudgets: user?.notifyBudgets ?? true,
        subscriptionCount,
        pushConfigured: isPushConfigured(),
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateNotificationPreferences = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  const { notifyTransactions, notifyBills, notifyBudgets } = req.body;

  try {
    const data: { notifyTransactions?: boolean; notifyBills?: boolean; notifyBudgets?: boolean } = {};
    if (typeof notifyTransactions === 'boolean') data.notifyTransactions = notifyTransactions;
    if (typeof notifyBills === 'boolean') data.notifyBills = notifyBills;
    if (typeof notifyBudgets === 'boolean') data.notifyBudgets = notifyBudgets;

    const updated = await prisma.user.update({
      where: { id: userId },
      data,
      select: { notifyTransactions: true, notifyBills: true, notifyBudgets: true },
    });

    res.status(200).json({
      success: true,
      message: 'Preferensi notifikasi diperbarui',
      data: updated,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const subscribePush = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  const { endpoint, keys } = req.body || {};
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    res.status(400).json({ success: false, message: 'Data subscription push tidak lengkap' });
    return;
  }

  try {
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 255) || null;

    await prisma.pushSubscription.upsert({
      where: {
        userId_endpoint: {
          userId,
          endpoint: String(endpoint),
        },
      },
      update: {
        p256dh: String(keys.p256dh),
        auth: String(keys.auth),
        userAgent,
      },
      create: {
        userId,
        endpoint: String(endpoint),
        p256dh: String(keys.p256dh),
        auth: String(keys.auth),
        userAgent,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Perangkat berhasil didaftarkan untuk push notification',
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const unsubscribePush = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  const { endpoint } = req.body || {};

  try {
    if (endpoint) {
      await prisma.pushSubscription.deleteMany({
        where: { userId, endpoint: String(endpoint) },
      });
    } else {
      await prisma.pushSubscription.deleteMany({ where: { userId } });
    }

    res.status(200).json({
      success: true,
      message: 'Push notification untuk perangkat ini dinonaktifkan',
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const sendTestNotification = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  try {
    const title = 'Moneta Notifikasi Real-Time Aktif!';
    const body = 'Kamu akan menerima pengingat tagihan bulanan, batas anggaran & notifikasi transaksi secara real-time.';

    await createAndEmitNotification(userId, {
      type: 'SYSTEM',
      title,
      message: body,
      actionUrl: '/dashboard',
      metadata: { source: 'test-button' },
    });

    let sent = 0;
    if (isPushConfigured()) {
      sent = await sendPushToUser(userId, {
        title,
        body,
        url: '/dashboard',
        tag: 'moneta-test',
      });
    }

    res.status(200).json({
      success: true,
      message:
        sent > 0
          ? `Notifikasi real-time & push berhasil dikirim ke ${sent} perangkat`
          : 'Notifikasi real-time berhasil dikirim ke kotak masuk aplikasi',
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const VALID_NOTIFICATION_TYPES = new Set<string>([
  'TRANSACTION',
  'BUDGET',
  'BILL',
  'DEBT',
  'SUMMARY',
  'SYSTEM',
]);

export const getNotifications = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  try {
    const rawType = String(req.query.type || 'ALL').toUpperCase();
    const unreadOnly = String(req.query.unreadOnly || 'false') === 'true';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    const where: any = { userId };
    if (rawType !== 'ALL' && VALID_NOTIFICATION_TYPES.has(rawType)) {
      where.type = rawType as NotificationType;
    }
    if (unreadOnly) {
      where.isRead = false;
    }

    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      prisma.notification.count({
        where: { userId, isRead: false },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: notifications,
      unreadCount,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getUnreadCount = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  try {
    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });

    res.status(200).json({
      success: true,
      unreadCount,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const markNotificationRead = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  const id = Number(req.params.id);
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ success: false, message: 'ID notifikasi tidak valid' });
    return;
  }

  try {
    const existing = await prisma.notification.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan' });
      return;
    }

    const updated = existing.isRead
      ? existing
      : await prisma.notification.update({
          where: { id },
          data: { isRead: true },
        });

    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });
    emitUnreadCountToUser(userId, unreadCount);

    res.status(200).json({
      success: true,
      data: updated,
      unreadCount,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const markAllNotificationsRead = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  try {
    await prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });

    emitUnreadCountToUser(userId, 0);

    res.status(200).json({
      success: true,
      message: 'Semua notifikasi ditandai telah dibaca',
      unreadCount: 0,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteNotification = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  const id = Number(req.params.id);
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ success: false, message: 'ID notifikasi tidak valid' });
    return;
  }

  try {
    const existing = await prisma.notification.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Notifikasi tidak ditemukan' });
      return;
    }

    await prisma.notification.delete({ where: { id } });

    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });
    emitUnreadCountToUser(userId, unreadCount);

    res.status(200).json({
      success: true,
      message: 'Notifikasi dihapus',
      unreadCount,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteReadNotifications = async (
  req: AuthenticatedRequest,
  res: Response
): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }

  try {
    const result = await prisma.notification.deleteMany({
      where: { userId, isRead: true },
    });

    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });
    emitUnreadCountToUser(userId, unreadCount);

    res.status(200).json({
      success: true,
      message: `${result.count} notifikasi terbaca dihapus`,
      deletedCount: result.count,
      unreadCount,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};
