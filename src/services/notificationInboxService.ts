import type { NotificationType, Prisma } from '@prisma/client';
import prisma from '../config/db.js';
import { emitNotificationToUser } from './socketService.js';

export interface CreateNotificationInput {
  type: NotificationType;
  title: string;
  message: string;
  actionUrl?: string | null;
  metadata?: Prisma.InputJsonValue;
}

/**
 * Stores an in-app notification in MySQL and immediately pushes it
 * over Socket.IO to all active sessions of the user.
 */
export async function createAndEmitNotification(
  userId: number,
  input: CreateNotificationInput
) {
  try {
    const notification = await prisma.notification.create({
      data: {
        userId,
        type: input.type,
        title: input.title.slice(0, 150),
        message: input.message,
        actionUrl: input.actionUrl || null,
        metadata: input.metadata ?? undefined,
      },
    });

    const unreadCount = await prisma.notification.count({
      where: { userId, isRead: false },
    });

    emitNotificationToUser(userId, notification, unreadCount);
    return notification;
  } catch (err: any) {
    console.error('[NotificationInbox] Gagal menyimpan/emit notifikasi:', err?.message || err);
    return null;
  }
}
