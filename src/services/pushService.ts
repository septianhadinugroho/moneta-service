import * as webpushNamespace from 'web-push';
import prisma from '../config/db.js';
import { getLocalDateParts, getLocalTodayString, getMonthDateRange } from '../utils/dateRange.js';
import { createAndEmitNotification } from './notificationInboxService.js';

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
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { notifyTransactions: true },
    });
    if (!user?.notifyTransactions) return;

    const txType = String(tx.type || '').toUpperCase();
    const numericAmount = Number(tx.amount || 0);
    const formattedAmount = formatIdr(numericAmount);
    const label = tx.description || tx.categoryName || 'Transaksi';
    const walletLabel = tx.walletName || 'Dompet';

    const detailUrl = tx.id ? `/dashboard/transactions/${tx.id}` : '/dashboard/transactions';

    let payload: PushPayload;
    if (txType === 'INCOME') {
      payload = {
        title: `Pemasukan +${formattedAmount}`,
        body: `${label} • ${walletLabel}`,
        url: detailUrl,
        tag: tx.id ? `tx-${tx.id}` : 'tx-income',
      };
    } else if (txType === 'TRANSFER') {
      payload = {
        title: `Transfer ${formattedAmount}`,
        body: `${walletLabel} -> ${tx.destinationWalletName || 'Dompet Tujuan'}`,
        url: detailUrl,
        tag: tx.id ? `tx-${tx.id}` : 'tx-transfer',
      };
    } else {
      payload = {
        title: `Pengeluaran -${formattedAmount}`,
        body: `${label} • ${walletLabel}`,
        url: detailUrl,
        tag: tx.id ? `tx-${tx.id}` : 'tx-expense',
      };
    }

    await Promise.allSettled([
      createAndEmitNotification(userId, {
        type: 'TRANSACTION',
        title: payload.title,
        message: payload.body,
        actionUrl: payload.url || '/dashboard/transactions',
        metadata: {
          transactionId: tx.id ?? null,
          txType,
          amount: numericAmount,
          categoryName: tx.categoryName || null,
          walletName: walletLabel,
          destinationWalletName: tx.destinationWalletName || null,
          description: tx.description || null,
        },
      }),
      sendPushToUser(userId, payload),
    ]);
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
  if (!opts.categoryId) return;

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
      const title = `Anggaran ${catName} Melebihi Batas!`;
      const body = `Terpakai ${formatIdr(spentAfter)} dari batas ${formatIdr(limit)} (${Math.round(currPct)}%).`;
      await Promise.allSettled([
        createAndEmitNotification(userId, {
          type: 'BUDGET',
          title,
          message: body,
          actionUrl: '/dashboard/budgets',
          metadata: {
            budgetId: budget.id,
            categoryName: catName,
            spent: spentAfter,
            limit,
            percentage: Math.round(currPct),
          },
        }),
        sendPushToUser(userId, {
          title,
          body,
          url: '/dashboard/budgets',
          tag: `budget-over-${budget.id}-${year}-${month}`,
        }),
      ]);
    } else if (prevPct < 80 && currPct >= 80) {
      const title = `Anggaran ${catName} Mencapai ${Math.round(currPct)}%`;
      const body = `Terpakai ${formatIdr(spentAfter)} dari batas ${formatIdr(limit)}.`;
      await Promise.allSettled([
        createAndEmitNotification(userId, {
          type: 'BUDGET',
          title,
          message: body,
          actionUrl: '/dashboard/budgets',
          metadata: {
            budgetId: budget.id,
            categoryName: catName,
            spent: spentAfter,
            limit,
            percentage: Math.round(currPct),
          },
        }),
        sendPushToUser(userId, {
          title,
          body,
          url: '/dashboard/budgets',
          tag: `budget-warn-${budget.id}-${year}-${month}`,
        }),
      ]);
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

    const [, count] = await Promise.all([
      createAndEmitNotification(sub.userId, {
        type: 'BILL',
        title,
        message: body,
        actionUrl: '/dashboard/subscriptions',
        metadata: {
          subscriptionId: sub.id,
          name: sub.name,
          amount: Number(sub.amount || 0),
          dueDate: sub.dueDate,
          daysLeft,
        },
      }),
      sendPushToUser(sub.userId, {
        title,
        body,
        url: '/dashboard/subscriptions',
        tag: `bill-${sub.id}-${todayStr}`,
      }),
    ]);

    if (count > 0) {
      sentNotifications += count;
    }
    await prisma.subscription.update({
      where: { id: sub.id },
      data: { lastNotifiedDate: todayStr },
    });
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

    const [, count] = await Promise.all([
      createAndEmitNotification(debt.userId, {
        type: 'DEBT',
        title,
        message: body,
        actionUrl: '/dashboard/debts',
        metadata: {
          debtId: debt.id,
          debtType: debt.type,
          personName: debt.personName,
          remainingAmount: remaining,
          daysLeft,
        },
      }),
      sendPushToUser(debt.userId, {
        title,
        body,
        url: '/dashboard/debts',
        tag: `debt-${debt.id}-${todayStr}`,
      }),
    ]);

    if (count > 0) {
      sentNotifications += count;
    }
    await prisma.debt.update({
      where: { id: debt.id },
      data: { lastNotifiedDate: todayStr },
    });
  }

  return sentNotifications;
}

let schedulerStarted = false;
let lastWeeklySummaryDate: string | null = null;
let lastMonthlySummaryDate: string | null = null;
let lastNotificationCleanupDate: string | null = null;

async function sendPeriodSummaryToSubscribers(
  startDate: Date,
  endDate: Date,
  title: string,
  periodLabel: string,
  tag: string
): Promise<number> {
  if (!ensureVapidConfigured()) return 0;

  const users = await prisma.user.findMany({
    where: {
      pushSubscriptions: { some: {} },
    },
    select: { id: true },
  });

  if (users.length === 0) return 0;

  const userIds = users.map((u) => u.id);
  const grouped = await prisma.transaction.groupBy({
    by: ['userId', 'type'],
    where: {
      userId: { in: userIds },
      type: { in: ['INCOME', 'EXPENSE'] },
      date: { gte: startDate, lte: endDate },
    },
    _sum: { amount: true },
  });

  const totals = new Map<number, { income: number; expense: number }>();
  grouped.forEach((row) => {
    const entry = totals.get(row.userId) || { income: 0, expense: 0 };
    const amt = Number(row._sum.amount || 0);
    if (row.type === 'INCOME') entry.income += amt;
    if (row.type === 'EXPENSE') entry.expense += amt;
    totals.set(row.userId, entry);
  });

  let sentCount = 0;
  for (const userId of userIds) {
    const stats = totals.get(userId) || { income: 0, expense: 0 };
    if (stats.income === 0 && stats.expense === 0) continue;

    const net = stats.income - stats.expense;
    const netPrefix = net >= 0 ? '+' : '-';
    const body = `${periodLabel}: Masuk +${formatIdr(stats.income)} • Keluar -${formatIdr(stats.expense)} (${netPrefix}${formatIdr(Math.abs(net))})`;

    await createAndEmitNotification(userId, {
      type: 'SUMMARY',
      title,
      message: body,
      actionUrl: '/dashboard/stats',
      metadata: {
        periodLabel,
        income: stats.income,
        expense: stats.expense,
        net,
      },
    });

    sentCount += await sendPushToUser(userId, {
      title,
      body,
      url: '/dashboard/stats',
      tag,
    });
  }

  return sentCount;
}

export async function runWeeklySummaryNotifications(): Promise<number> {
  const todayStr = getLocalTodayString(DEFAULT_WIB_OFFSET);
  if (lastWeeklySummaryDate === todayStr) return 0;

  const tzOffsetMs = DEFAULT_WIB_OFFSET * 60 * 1000;
  const localParts = getLocalDateParts(new Date(), DEFAULT_WIB_OFFSET);
  const endDate = new Date(
    Date.UTC(localParts.year, localParts.month - 1, localParts.day, 23, 59, 59, 999) + tzOffsetMs
  );
  const startDate = new Date(
    Date.UTC(localParts.year, localParts.month - 1, localParts.day - 6, 0, 0, 0, 0) + tzOffsetMs
  );

  lastWeeklySummaryDate = todayStr;
  return sendPeriodSummaryToSubscribers(
    startDate,
    endDate,
    'Ringkasan Mingguan Moneta',
    '7 hari terakhir',
    `weekly-summary-${todayStr}`
  );
}

export async function runMonthlySummaryNotifications(): Promise<number> {
  const todayStr = getLocalTodayString(DEFAULT_WIB_OFFSET);
  if (lastMonthlySummaryDate === todayStr) return 0;

  const localParts = getLocalDateParts(new Date(), DEFAULT_WIB_OFFSET);
  const prevMonth = localParts.month === 1 ? 12 : localParts.month - 1;
  const prevYear = localParts.month === 1 ? localParts.year - 1 : localParts.year;
  const { startDate, endDate } = getMonthDateRange(prevMonth, prevYear, DEFAULT_WIB_OFFSET);

  lastMonthlySummaryDate = todayStr;
  return sendPeriodSummaryToSubscribers(
    startDate,
    endDate,
    'Ringkasan Bulanan Moneta',
    'Bulan lalu',
    `monthly-summary-${todayStr}`
  );
}

/**
 * Removes read in-app notifications older than 30 days once per local day.
 */
export async function cleanupOldNotifications(): Promise<number> {
  const todayStr = getLocalTodayString(DEFAULT_WIB_OFFSET);
  if (lastNotificationCleanupDate === todayStr) return 0;

  const cutoffDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const result = await prisma.notification.deleteMany({
    where: {
      isRead: true,
      createdAt: { lt: cutoffDate },
    },
  });

  lastNotificationCleanupDate = todayStr;
  if (result.count > 0) {
    console.log(`[NotificationCleanup] Menghapus ${result.count} notifikasi terbaca (>30 hari).`);
  }
  return result.count;
}

/**
 * Starts a daily scheduler for bill & debt reminders (from 08:00 WIB)
 * plus weekly (Sunday 19:00 WIB) & monthly (1st day 08:00 WIB) summaries.
 */
export function startBillReminderScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const checkAndSend = () => {
    const wibNow = new Date(Date.now() - DEFAULT_WIB_OFFSET * 60 * 1000);
    const wibHour = wibNow.getUTCHours();
    const wibDayOfWeek = wibNow.getUTCDay(); // 0 = Sunday
    const wibDayOfMonth = wibNow.getUTCDate();

    if (wibHour >= 8) {
      Promise.allSettled([
        runDailyBillReminders(),
        runDailyDebtReminders(),
        cleanupOldNotifications(),
      ]).catch((err) => {
        console.error('[WebPush] Scheduler error:', err?.message || err);
      });
    }

    if (wibDayOfWeek === 0 && wibHour === 19) {
      runWeeklySummaryNotifications().catch((err) => {
        console.error('[WebPush] Weekly summary error:', err?.message || err);
      });
    }

    if (wibDayOfMonth === 1 && wibHour === 8) {
      runMonthlySummaryNotifications().catch((err) => {
        console.error('[WebPush] Monthly summary error:', err?.message || err);
      });
    }
  };

  setTimeout(checkAndSend, 10_000);
  setInterval(checkAndSend, 15 * 60 * 1000);
}
