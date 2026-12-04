import { Request, Response } from 'express';
import prisma from '../config/db.js';
import { getLocalDateParts, getMonthDateRange, getYearDateRange } from '../utils/dateRange.js';

export const getDashboardSummary = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { month, year, tzOffset } = req.query;

  const {
    month: currentMonth,
    year: currentYear,
    startDate,
    endDate,
  } = getMonthDateRange(month, year, tzOffset);

  try {
    // 1. Total Net Worth dari seluruh wallet user (Saldo riil saat ini)
    const walletAggregate = await prisma.wallet.aggregate({
      where: { userId },
      _sum: { balance: true },
    });
    const totalNetWorth = Number(walletAggregate._sum.balance || 0);

    // 2. Ambil Transaksi KHUSUS Bulan & Tahun Aktif untuk Ringkasan Bulanan
    const monthlyTransactions = await prisma.transaction.findMany({
      where: {
        userId,
        date: {
          gte: startDate,
          lte: endDate,
        },
      },
      include: {
        category: { select: { id: true, name: true, color: true, icon: true } },
        wallet: { select: { id: true, name: true, color: true } },
      },
    });

    // 3. Ambil 5 Transaksi Terakhir (Tanpa Terbatas Bulan Aktif) agar Recent Tx selalu terisi
    const recentTransactions = await prisma.transaction.findMany({
      where: { userId },
      include: {
        category: { select: { id: true, name: true, color: true, icon: true } },
        wallet: { select: { id: true, name: true, color: true } },
        destinationWallet: { select: { id: true, name: true, color: true } },
      },
      orderBy: { date: 'desc' },
      take: 5,
    });

    let totalIncome = 0;
    let totalExpense = 0;

    const expenseMap: { [key: string]: { categoryId: any; categoryName: string; color: string; icon: string; totalAmount: number } } = {};
    const incomeMap: { [key: string]: { categoryId: any; categoryName: string; color: string; icon: string; totalAmount: number } } = {};

    monthlyTransactions.forEach((tx) => {
      const typeStr = String(tx.type || '').trim().toUpperCase();
      const amountNum = Number(tx.amount || 0);

      // Skip jika transaksi Transfer
      if (typeStr === 'TRANSFER') return;

      const catName = tx.category?.name || tx.description || 'Lain-lain';
      const catColor = tx.category?.color || '#64748b';
      const catIcon = tx.category?.icon || 'Tag';
      const mapKey = tx.category?.id ? String(tx.category.id) : catName.toLowerCase().trim();

      const isTransferCategory =
        catName.toLowerCase().includes('pemindahan') ||
        catName.toLowerCase().includes('transfer');

      if (typeStr === 'INCOME') {
        totalIncome += amountNum;
        if (!isTransferCategory) {
          if (!incomeMap[mapKey]) {
            incomeMap[mapKey] = {
              categoryId: mapKey,
              categoryName: catName,
              color: catColor,
              icon: catIcon,
              totalAmount: 0,
            };
          }
          incomeMap[mapKey].totalAmount += amountNum;
        }
      } else if (typeStr === 'EXPENSE') {
        totalExpense += amountNum;
        if (!isTransferCategory) {
          if (!expenseMap[mapKey]) {
            expenseMap[mapKey] = {
              categoryId: mapKey,
              categoryName: catName,
              color: catColor,
              icon: catIcon,
              totalAmount: 0,
            };
          }
          expenseMap[mapKey].totalAmount += amountNum;
        }
      }
    });

    // 4. Kirim Data User juga agar name tidak hilang di FE
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, avatar: true },
    });

    res.status(200).json({
      success: true,
      data: {
        user,
        period: { month: currentMonth, year: currentYear },
        totalNetWorth,
        monthlySummary: {
          income: totalIncome,
          expense: totalExpense,
          netSavings: totalIncome - totalExpense,
        },
        expenseCategoryBreakdown: Object.values(expenseMap),
        incomeCategoryBreakdown: Object.values(incomeMap),
        recentTransactions,
      },
    });
  } catch (error: any) {
    console.error('Error Dashboard Controller:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getDashboardStats = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { month, year, tzOffset } = req.query;

  const { month: targetMonth, year: targetYear } = getMonthDateRange(month, year, tzOffset);
  const { startDate: yearStart, endDate: yearEnd } = getYearDateRange(targetYear, tzOffset);
  const { year: currentLocalYear } = getLocalDateParts(new Date(), tzOffset);

  try {
    const [yearlyTransactions, dateBounds] = await Promise.all([
      prisma.transaction.findMany({
        where: {
          userId,
          date: {
            gte: yearStart,
            lte: yearEnd,
          },
        },
        select: {
          amount: true,
          type: true,
          date: true,
          category: { select: { id: true, name: true, color: true, icon: true } },
        },
      }),
      prisma.transaction.aggregate({
        where: { userId },
        _min: { date: true },
        _max: { date: true },
      }),
    ]);

    const yearsSet = new Set<number>([currentLocalYear, targetYear]);
    if (dateBounds._min.date && dateBounds._max.date) {
      const minYear = getLocalDateParts(dateBounds._min.date, tzOffset).year;
      const maxYear = getLocalDateParts(dateBounds._max.date, tzOffset).year;
      for (let y = minYear; y <= maxYear; y++) {
        yearsSet.add(y);
      }
    }
    const availableYears = Array.from(yearsSet).sort((a, b) => a - b);

    const monthlyCashFlow = Array.from({ length: 12 }, (_, idx) => ({
      month: idx + 1,
      income: 0,
      expense: 0,
    }));

    const categoryMap: Record<
      string,
      { name: string; value: number; color: string; icon: string }
    > = {};

    yearlyTransactions.forEach((tx) => {
      const typeStr = String(tx.type || '').trim().toUpperCase();
      if (typeStr !== 'INCOME' && typeStr !== 'EXPENSE') return;

      const amt = Number(tx.amount || 0);
      const localParts = getLocalDateParts(tx.date, tzOffset);

      if (localParts.year === targetYear && localParts.month >= 1 && localParts.month <= 12) {
        if (typeStr === 'INCOME') {
          monthlyCashFlow[localParts.month - 1].income += amt;
        } else {
          monthlyCashFlow[localParts.month - 1].expense += amt;
        }
      }

      if (typeStr === 'EXPENSE' && localParts.year === targetYear && localParts.month === targetMonth) {
        const catName = tx.category?.name || 'Lainnya';
        const catColor = tx.category?.color || '#0f172a';
        const catIcon = tx.category?.icon || 'Tag';

        if (!categoryMap[catName]) {
          categoryMap[catName] = {
            name: catName,
            value: 0,
            color: catColor,
            icon: catIcon,
          };
        }
        categoryMap[catName].value += amt;
      }
    });

    const expenseCategories = Object.values(categoryMap).sort((a, b) => b.value - a.value);

    res.status(200).json({
      success: true,
      data: {
        period: { month: targetMonth, year: targetYear },
        availableYears,
        monthlyCashFlow,
        expenseCategories,
      },
    });
  } catch (error: any) {
    console.error('Error Dashboard Stats Controller:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};