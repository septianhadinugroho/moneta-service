import * as webpushNamespace from 'web-push';
import prisma from '../config/db.js';
import { getLocalDateParts, getLocalTodayString, getMonthDateRange } from '../utils/dateRange.js';

const webpush = ((webpushNamespace as any).default || webpushNamespace) as typeof webpushNamespace;

const DEFAULT_WIB_OFFSET = -420; // UTC+7

let vapidInitialized = false;
let vapidWarningLogged = false;

export function isPushConfigured(): boolean {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function getVapidPublicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY || null;
}

function ensureVapidConfigured(): boolean {
  if (!isPushConfigured()) {
    if (!vapidWarningLogged) {
      vapidWarningLogged = true;
      console.warn('[WebPush] VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY belum diset. Push notification dinonaktifkan.');
    }
    return false;
  }

  if (!vapidInitialized) {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:admin@moneta.app',
      process.env.VAPID_PUBLIC_KEY!,
      process.env.VAPID_PRIVATE_KEY!
    );
    vapidInitialized = true;
  }
  return true;
}

function formatIdr(amount: number): string {
  return `Rp ${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(Math.round(amount))}`;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export async function sendPushToUser(userId: number, payload: PushPayload): Promise<number> {
  if (!ensureVapidConfigured()) return 0;

  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId },
  });

  if (subscriptions.length === 0) return 0;

  const serializedPayload = JSON.stringify(payload);
  let sentCount = 0;

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          serializedPayload,
          {
            urgency: 'high',
            TTL: 86400,
          }
        );
        sentCount++;
      } catch (err: any) {
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        } else {
          console.error(`[WebPush] Gagal kirim ke subscription ${sub.id}:`, err?.message || err);
        }
      }
    })
  );

  return sentCount;
}

export async function sendTransactionNotification(
  userId: number,
  tx: {
    id?: number;
    type: string;
    amount: number;
    description?: string | null;
    categoryName?: string | null;
    walletName?: string | null;
    destinationWalletName?: string | null;
  }
): Promise<void> {
  if (!ensureVapidConfigured()) return;

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { notifyTransactions: true },
    });
    if (!user?.notifyTransactions) return;

    const txType = String(tx.type || '').toUpperCase();
    const formattedAmount = formatIdr(Number(tx.amount || 0));
    const label = tx.description || tx.categoryName || 'Transaksi';
    const walletLabel = tx.walletName || 'Dompet';

    let payload: PushPayload;
    if (txType === 'INCOME') {
      payload = {
        title: `Pemasukan +${formattedAmount}`,
        body: `${label} • ${walletLabel}`,
        url: '/dashboard/transactions',
        tag: tx.id ? `tx-${tx.id}` : 'tx-income',
      };
    } else if (txType === 'TRANSFER') {
      payload = {
        title: `Transfer ${formattedAmount}`,
        body: `${walletLabel} -> ${tx.destinationWalletName || 'Dompet Tujuan'}`,
        url: '/dashboard/transactions',
        tag: tx.id ? `tx-${tx.id}` : 'tx-transfer',
      };
    } else {
      payload = {
        title: `Pengeluaran -${formattedAmount}`,
        body: `${label} • ${walletLabel}`,
        url: '/dashboard/transactions',
        tag: tx.id ? `tx-${tx.id}` : 'tx-expense',
      };
    }

    await sendPushToUser(userId, payload);
  } catch (err: any) {
    console.error('[WebPush] Error sendTransactionNotification:', err?.message || err);
  }
}

export async function sendBudgetThresholdNotification(
  userId: number,
  opts: {
    categoryId?: number | null;
    amount: number;
    date: Date;
    tzOffset?: unknown;
  }
): Promise<void> {
  if (!ensureVapidConfigured() || !opts.categoryId) return;

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { notifyBudgets: true },
    });
    if (!user?.notifyBudgets) return;

    const { month, year } = getLocalDateParts(opts.date, opts.tzOffset);
    const budget = await prisma.budget.findUnique({
      where: {
        userId_categoryId_month_year: {
          userId,
          categoryId: opts.categoryId,
          month,
          year,
        },
      },
      include: {
        category: { select: { name: true } },
      },
    });

    if (!budget) return;
    const limit = Number(budget.limitAmount || 0);
    if (limit <= 0) return;

    const { startDate, endDate } = getMonthDateRange(month, year, opts.tzOffset);
    const spentAggregate = await prisma.transaction.aggregate({
      where: {
        userId,
        categoryId: opts.categoryId,
        type: 'EXPENSE',
        date: { gte: startDate, lte: endDate },
      },
      _sum: { amount: true },
    });

    const spentAfter = Number(spentAggregate._sum.amount || 0);
    const spentBefore = Math.max(0, spentAfter - Number(opts.amount || 0));

    const prevPct = (spentBefore / limit) * 100;
    const currPct = (spentAfter / limit) * 100;
    const catName = budget.category?.name || 'Kategori';

    if (prevPct < 100 && currPct >= 100) {
      await sendPushToUser(userId, {
        title: `Anggaran ${catName} Melebihi Batas!`,
        body: `Terpakai ${formatIdr(spentAfter)} dari batas ${formatIdr(limit)} (${Math.round(currPct)}%).`,
        url: '/dashboard/budgets',
        tag: `budget-over-${budget.id}-${year}-${month}`,
      });
    } else if (prevPct < 80 && currPct >= 80) {
      await sendPushToUser(userId, {
        title: `Anggaran ${catName} Mencapai ${Math.round(currPct)}%`,
        body: `Terpakai ${formatIdr(spentAfter)} dari batas ${formatIdr(limit)}.`,
        url: '/dashboard/budgets',
        tag: `budget-warn-${budget.id}-${year}-${month}`,
      });
    }
  } catch (err: any) {
    console.error('[WebPush] Error sendBudgetThresholdNotification:', err?.message || err);
  }
}

function getDaysUntilDueInLocal(
  dueDay: number,
  reminderDays: number,
  localParts: { year: number; month: number; day: number }
): number {
  const todayUtc = Date.UTC(localParts.year, localParts.month - 1, localParts.day);
  const daysInThisMonth = new Date(Date.UTC(localParts.year, localParts.month, 0)).getUTCDate();
  const thisMonthTargetUtc = Date.UTC(
    localParts.year,
    localParts.month - 1,
    Math.min(dueDay, daysInThisMonth)
  );
  const msPerDay = 24 * 60 * 60 * 1000;
  const diffThisMonth = Math.round((thisMonthTargetUtc - todayUtc) / msPerDay);

  if (diffThisMonth >= 0) return diffThisMonth;

  const daysInNextMonth = new Date(Date.UTC(localParts.year, localParts.month + 1, 0)).getUTCDate();
  const nextMonthTargetUtc = Date.UTC(
    localParts.year,
    localParts.month,
    Math.min(dueDay, daysInNextMonth)
  );
  const diffNextMonth = Math.round((nextMonthTargetUtc - todayUtc) / msPerDay);

  return diffNextMonth <= reminderDays ? diffNextMonth : diffThisMonth;
}

export async function runDailyBillReminders(): Promise<number> {
  if (!ensureVapidConfigured()) return 0;

  const now = new Date();
  const localParts = getLocalDateParts(now, DEFAULT_WIB_OFFSET);
  const todayStr = getLocalTodayString(DEFAULT_WIB_OFFSET);

  const dueSubscriptions = await prisma.subscription.findMany({
    where: {
      status: 'ACTIVE',
      OR: [{ lastNotifiedDate: null }, { lastNotifiedDate: { not: todayStr } }],
      user: {
        notifyBills: true,
        pushSubscriptions: { some: {} },
      },
    },
    include: {
      payments: {
        where: { month: localParts.month, year: localParts.year },
        select: { id: true },
      },
    },
  });

  let sentNotifications = 0;

  for (const sub of dueSubscriptions) {
    if (sub.payments.length > 0) continue;

    const reminderDays = sub.reminderDays || 3;
    const daysLeft = getDaysUntilDueInLocal(sub.dueDate, reminderDays, localParts);

    if (daysLeft < 0 || daysLeft > reminderDays) continue;

    const formattedAmount = formatIdr(Number(sub.amount || 0));
    const title =
      daysLeft === 0
        ? `Tagihan Jatuh Tempo Hari Ini: ${sub.name}`
        : `Pengingat Tagihan (H-${daysLeft}): ${sub.name}`;
    const body =
      daysLeft === 0
        ? `Nominal ${formattedAmount} jatuh tempo hari ini. Ketuk untuk bayar.`
        : `Nominal ${formattedAmount} jatuh tempo tanggal ${sub.dueDate}.`;

    const count = await sendPushToUser(sub.userId, {
      title,
      body,
      url: '/dashboard/subscriptions',
      tag: `bill-${sub.id}-${todayStr}`,
    });

    if (count > 0) {
      sentNotifications += count;
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { lastNotifiedDate: todayStr },
      });
    }
  }

  return sentNotifications;
}

export async function runDailyDebtReminders(): Promise<number> {
  if (!ensureVapidConfigured()) return 0;

  const now = new Date();
  const localParts = getLocalDateParts(now, DEFAULT_WIB_OFFSET);
  const todayStr = getLocalTodayString(DEFAULT_WIB_OFFSET);
  const todayUtc = Date.UTC(localParts.year, localParts.month - 1, localParts.day);
  const msPerDay = 24 * 60 * 60 * 1000;
  const reminderWindowDays = 3;

  const dueDebts = await prisma.debt.findMany({
    where: {
      status: { in: ['UNPAID', 'PARTIAL'] },
      dueDate: { not: null },
      OR: [{ lastNotifiedDate: null }, { lastNotifiedDate: { not: todayStr } }],
      user: {
        notifyBills: true,
        pushSubscriptions: { some: {} },
      },
    },
  });

  let sentNotifications = 0;

  for (const debt of dueDebts) {
    if (!debt.dueDate) continue;

    const remaining = Math.max(0, Number(debt.amount) - Number(debt.paidAmount));
    if (remaining <= 0) continue;

    const dueLocal = getLocalDateParts(debt.dueDate, DEFAULT_WIB_OFFSET);
    const dueUtc = Date.UTC(dueLocal.year, dueLocal.month - 1, dueLocal.day);
    const daysLeft = Math.round((dueUtc - todayUtc) / msPerDay);

    if (daysLeft < 0 || daysLeft > reminderWindowDays) continue;

    const label =
      debt.type === 'LOAN'
        ? `Piutang dari ${debt.personName}`
        : `Utang ke ${debt.personName}`;
    const title =
      daysLeft === 0
        ? `Jatuh Tempo Hari Ini: ${label}`
        : `Pengingat Jatuh Tempo (H-${daysLeft}): ${label}`;
    const body = `Sisa ${formatIdr(remaining)}. Ketuk untuk melihat detail.`;

    const count = await sendPushToUser(debt.userId, {
      title,
      body,
      url: '/dashboard/debts',
      tag: `debt-${debt.id}-${todayStr}`,
    });

    if (count > 0) {
      sentNotifications += count;
      await prisma.debt.update({
        where: { id: debt.id },
        data: { lastNotifiedDate: todayStr },
      });
    }
  }

  return sentNotifications;
}

let schedulerStarted = false;

/**
 * Starts a daily scheduler for bill & debt reminders (fires from 08:00 WIB onwards; deduplicated per day).
 */
export function startBillReminderScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const checkAndSend = () => {
    const wibNow = new Date(Date.now() - DEFAULT_WIB_OFFSET * 60 * 1000);
    const wibHour = wibNow.getUTCHours();
    if (wibHour >= 8) {
      Promise.allSettled([runDailyBillReminders(), runDailyDebtReminders()]).catch((err) => {
        console.error('[WebPush] Scheduler error:', err?.message || err);
      });
    }
  };

  setTimeout(checkAndSend, 10_000);
  setInterval(checkAndSend, 15 * 60 * 1000);
}
