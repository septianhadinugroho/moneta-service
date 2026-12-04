import { Response } from 'express';
import prisma from '../config/db.js';
import { AuthenticatedRequest } from '../middlewares/authMiddleware.js';
import {
  getVapidPublicKey,
  isPushConfigured,
  sendPushToUser,
} from '../services/pushService.js';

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

  if (!isPushConfigured()) {
    res.status(503).json({
      success: false,
      message: 'VAPID keys belum dikonfigurasi di server.',
    });
    return;
  }

  try {
    const sent = await sendPushToUser(userId, {
      title: 'Moneta Push Notification Aktif!',
      body: 'Kamu akan menerima pengingat tagihan bulanan & notifikasi transaksi.',
      url: '/dashboard',
      tag: 'moneta-test',
    });

    if (sent === 0) {
      res.status(400).json({
        success: false,
        message: 'Belum ada perangkat aktif yang terdaftar untuk user ini.',
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: `Notifikasi uji berhasil dikirim ke ${sent} perangkat`,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};
