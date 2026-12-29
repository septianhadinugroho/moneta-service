import { Request, Response } from 'express';
import prisma from '../config/db.js';
import { getCustomDateRange, getMonthDateRange, getYearDateRange } from '../utils/dateRange.js';
import { verifyUserCategory, verifyUserWallet } from '../utils/ownership.js';
import { sendBudgetThresholdNotification, sendTransactionNotification } from '../services/pushService.js';

const VALID_TX_TYPES = new Set(['INCOME', 'EXPENSE', 'TRANSFER']);

// 1. GET TRANSACTIONS (WITH SEARCH, FILTER & PAGINATION)
export const getTransactions = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { 
    month, 
    year, 
    walletId, 
    categoryId, 
    search, 
    startDate, 
    endDate, 
    tzOffset,
    page = 1, 
    limit = 10 
  } = req.query;

  try {
    const pageNum = Math.max(1, Number(page));
    const limitNum = Math.max(1, Number(limit));
    const skip = (pageNum - 1) * limitNum;

    const whereCondition: any = { userId };

    if (walletId) {
      whereCondition.OR = [
        { walletId: Number(walletId) },
        { destinationWalletId: Number(walletId) }
      ];
    }

    if (categoryId) {
      whereCondition.categoryId = Number(categoryId);
    }

    if (search && String(search).trim() !== '') {
      whereCondition.description = {
        contains: String(search).trim(),
      };
    }

    if (startDate && endDate) {
      const { start, end } = getCustomDateRange(String(startDate), String(endDate), tzOffset);
      whereCondition.date = { gte: start, lte: end };
    } else if (month && year) {
      const { startDate: startOfMonth, endDate: endOfMonth } = getMonthDateRange(month, year, tzOffset);
      whereCondition.date = { gte: startOfMonth, lte: endOfMonth };
    } else if (year) {
      const { startDate: startOfYear, endDate: endOfYear } = getYearDateRange(year, tzOffset);
      whereCondition.date = { gte: startOfYear, lte: endOfYear };
    }

    const totalItems = await prisma.transaction.count({ where: whereCondition });
    const totalPages = Math.ceil(totalItems / limitNum);

    const transactions = await prisma.transaction.findMany({
      where: whereCondition,
      include: {
        wallet: { select: { id: true, name: true, color: true } },
        destinationWallet: { select: { id: true, name: true, color: true } },
        category: { select: { id: true, name: true, icon: true, color: true, type: true } },
      },
      orderBy: { date: 'desc' },
      skip,
      take: limitNum,
    });

    res.status(200).json({
      success: true,
      data: transactions,
      pagination: {
        totalItems,
        totalPages,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 1B. GET SINGLE TRANSACTION BY ID
export const getTransactionById = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ success: false, message: 'ID transaksi tidak valid' });
    return;
  }

  try {
    const transaction = await prisma.transaction.findFirst({
      where: { id, userId },
      include: {
        wallet: { select: { id: true, name: true, color: true, type: true } },
        destinationWallet: { select: { id: true, name: true, color: true, type: true } },
        category: { select: { id: true, name: true, icon: true, color: true, type: true } },
        subscriptionPayment: { select: { id: true, subscriptionId: true, month: true, year: true } },
      },
    });

    if (!transaction) {
      res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan' });
      return;
    }

    res.status(200).json({ success: true, data: transaction });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// 2. CREATE TRANSACTION (INCOME, EXPENSE, & TRANSFER)
export const createTransaction = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { walletId, destinationWalletId, categoryId, amount, type, description, notes, date, tzOffset } = req.body;

  if (!walletId || !amount || !type) {
    res.status(400).json({
      success: false,
      message: 'Wallet ID, Amount, dan Type wajib diisi',
    });
    return;
  }

  const parsedAmount = parseFloat(amount);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    res.status(400).json({ success: false, message: 'Nominal transaksi harus bernilai positif' });
    return;
  }

  const txType = String(type).toUpperCase();
  if (!VALID_TX_TYPES.has(txType)) {
    res.status(400).json({ success: false, message: 'Tipe transaksi tidak valid' });
    return;
  }
  const noteText = notes || description || null;

  try {
    const result = await prisma.$transaction(async (tx) => {
      await verifyUserWallet(tx, Number(walletId), userId, 'Dompet asal');

      if (txType !== 'TRANSFER' && categoryId) {
        await verifyUserCategory(tx, Number(categoryId), userId);
      }

      if (txType === 'TRANSFER') {
        if (!destinationWalletId) throw new Error('Dompet tujuan wajib dipilih');
        if (Number(walletId) === Number(destinationWalletId)) {
          throw new Error('Dompet asal dan tujuan tidak boleh sama');
        }

        await verifyUserWallet(tx, Number(destinationWalletId), userId, 'Dompet tujuan');

        await tx.wallet.update({
          where: { id: Number(walletId) },
          data: { balance: { decrement: parsedAmount } },
        });

        await tx.wallet.update({
          where: { id: Number(destinationWalletId) },
          data: { balance: { increment: parsedAmount } },
        });
      } else {
        const balanceChange = txType === 'INCOME' ? parsedAmount : -parsedAmount;
        await tx.wallet.update({
          where: { id: Number(walletId) },
          data: { balance: { increment: balanceChange } },
        });
      }

      const transactionData: any = {
        userId,
        walletId: Number(walletId),
        destinationWalletId: txType === 'TRANSFER' && destinationWalletId ? Number(destinationWalletId) : null,
        categoryId: txType === 'TRANSFER' ? null : (categoryId ? Number(categoryId) : null),
        amount: parsedAmount,
        type: txType as any,
        description: noteText,
        date: date ? new Date(date) : new Date(),
      };

      return await tx.transaction.create({
        data: transactionData,
        include: {
          wallet: { select: { id: true, name: true } },
          destinationWallet: { select: { id: true, name: true } },
          category: { select: { id: true, name: true, icon: true } },
        } as any,
      });
    });

    void sendTransactionNotification(userId, {
      id: result.id,
      type: txType,
      amount: parsedAmount,
      description: result.description,
      categoryName: (result as any).category?.name,
      walletName: (result as any).wallet?.name,
      destinationWalletName: (result as any).destinationWallet?.name,
    });

    if (txType === 'EXPENSE' && result.categoryId) {
      void sendBudgetThresholdNotification(userId, {
        categoryId: result.categoryId,
        amount: parsedAmount,
        date: result.date,
        tzOffset: tzOffset ?? req.query?.tzOffset,
      });
    }

    res.status(201).json({
      success: true,
      message: 'Transaksi berhasil dicatat',
      data: result,
    });
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// 3. UPDATE TRANSACTION
export const updateTransaction = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { id } = req.params;
  const { walletId, destinationWalletId, categoryId, amount, type, description, notes, date, tzOffset } = req.body;

  try {
    const updatedResult = await prisma.$transaction(async (tx) => {
      const oldTx: any = await tx.transaction.findFirst({
        where: { id: Number(id), userId },
      });

      if (!oldTx) throw new Error('Transaksi tidak ditemukan');

      const oldAmount = Number(oldTx.amount);
      const oldType = String(oldTx.type).toUpperCase();
      const newAmount = amount !== undefined ? parseFloat(amount) : oldAmount;
      if (isNaN(newAmount) || newAmount <= 0) {
        throw new Error('Nominal transaksi harus bernilai positif');
      }

      const newType = type ? String(type).toUpperCase() : oldType;
      if (!VALID_TX_TYPES.has(newType)) {
        throw new Error('Tipe transaksi tidak valid');
      }

      const newWalletId = walletId ? Number(walletId) : oldTx.walletId;
      const newDestWalletId = destinationWalletId !== undefined ? (destinationWalletId ? Number(destinationWalletId) : null) : oldTx.destinationWalletId;

      await verifyUserWallet(tx, newWalletId, userId, 'Dompet asal');
      if (newType === 'TRANSFER') {
        if (!newDestWalletId) throw new Error('Dompet tujuan wajib dipilih');
        if (newWalletId === newDestWalletId) throw new Error('Dompet asal dan tujuan tidak boleh sama');
        await verifyUserWallet(tx, newDestWalletId, userId, 'Dompet tujuan');
      } else if (categoryId) {
        await verifyUserCategory(tx, Number(categoryId), userId);
      }

      if (oldType === 'TRANSFER') {
        await tx.wallet.update({
          where: { id: oldTx.walletId },
          data: { balance: { increment: oldAmount } },
        });
        if (oldTx.destinationWalletId) {
          await tx.wallet.update({
            where: { id: oldTx.destinationWalletId },
            data: { balance: { decrement: oldAmount } },
          });
        }
      } else {
        const rollbackAmount = oldType === 'INCOME' ? -oldAmount : oldAmount;
        await tx.wallet.update({
          where: { id: oldTx.walletId },
          data: { balance: { increment: rollbackAmount } },
        });
      }

      if (newType === 'TRANSFER') {
        if (!newDestWalletId) throw new Error('Dompet tujuan wajib dipilih');
        if (newWalletId === newDestWalletId) throw new Error('Dompet asal dan tujuan tidak boleh sama');

        await tx.wallet.update({
          where: { id: newWalletId },
          data: { balance: { decrement: newAmount } },
        });

        await tx.wallet.update({
          where: { id: newDestWalletId },
          data: { balance: { increment: newAmount } },
        });
      } else {
        const newBalanceChange = newType === 'INCOME' ? newAmount : -newAmount;
        await tx.wallet.update({
          where: { id: newWalletId },
          data: { balance: { increment: newBalanceChange } },
        });
      }

      const noteText = notes !== undefined ? notes : (description !== undefined ? description : oldTx.description);

      const updateData: any = {
        walletId: newWalletId,
        destinationWalletId: newType === 'TRANSFER' ? newDestWalletId : null,
        categoryId: newType === 'TRANSFER' ? null : (categoryId !== undefined ? (categoryId ? Number(categoryId) : null) : oldTx.categoryId),
        amount: newAmount,
        type: newType as any,
        description: noteText,
        date: date ? new Date(date) : oldTx.date,
      };

      return await tx.transaction.update({
        where: { id: Number(id) },
        data: updateData,
        include: {
          wallet: { select: { id: true, name: true } },
          category: { select: { id: true, name: true, icon: true } },
        } as any,
      });
    });

    res.status(200).json({
      success: true,
      message: 'Transaksi berhasil diperbarui',
      data: updatedResult,
    });
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// 4. DELETE TRANSACTION (DENGAN CASCADE ROLLBACK KELOMPOK UTANG/PIUTANG)
export const deleteTransaction = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { id } = req.params;
  const txId = Number(id);

  try {
    const transaction: any = await prisma.transaction.findFirst({
      where: { id: txId, userId },
      include: {
        subscriptionPayment: true,
        debtInitial: {
          include: {
            payments: {
              include: { transaction: true }
            }
          }
        },
        debtPayment: { include: { debt: true } },
      },
    });

    if (!transaction) {
      res.status(404).json({ success: false, message: 'Transaksi tidak ditemukan' });
      return;
    }

    const parsedAmount = Number(transaction.amount);
    const txType = String(transaction.type).toUpperCase();

    await prisma.$transaction(
      async (tx) => {
        // A. JIKA TRANSAKSI INI ADALAH PEMBUATAN UTANG/PIUTANG AWAL -> REVERT TOTAL KELOMPOK
        if (transaction.debtInitial) {
          const debt = transaction.debtInitial;

          // 1. Rollback & Hapus Semua Transaksi Cicilan
          for (const payment of debt.payments) {
            if (payment.transaction) {
              const payTx = payment.transaction;
              const payRollback = payTx.type === 'INCOME' ? -Number(payTx.amount) : Number(payTx.amount);
              
              await tx.wallet.update({
                where: { id: payTx.walletId },
                data: { balance: { increment: payRollback } },
              });

              await tx.transaction.delete({ where: { id: payTx.id } });
            }
          }

          // 2. Rollback Saldo Transaksi Awal
          const mainRollback = txType === 'INCOME' ? -parsedAmount : parsedAmount;
          await tx.wallet.update({
            where: { id: transaction.walletId },
            data: { balance: { increment: mainRollback } },
          });

          // 3. Hapus Data Utama Debt (DebtPayment terhapus otomatis via Cascade DB)
          await tx.debt.delete({ where: { id: debt.id } });

          // 4. Hapus Transaksi Utama
          await tx.transaction.delete({ where: { id: txId } });

          return;
        }

        // B. ROLLBACK SALDO BIASA / TRANSFER
        if (txType === 'TRANSFER') {
          await tx.wallet.update({
            where: { id: transaction.walletId },
            data: { balance: { increment: parsedAmount } },
          });
          if (transaction.destinationWalletId) {
            await tx.wallet.update({
              where: { id: transaction.destinationWalletId },
              data: { balance: { decrement: parsedAmount } },
            });
          }
        } else {
          const balanceRollback = txType === 'INCOME' ? -parsedAmount : parsedAmount;
          await tx.wallet.update({
            where: { id: transaction.walletId },
            data: { balance: { increment: balanceRollback } },
          });
        }

        // C. REVERT TAGIHAN RUTIN (SUBSCRIPTION)
        if (transaction.subscriptionPayment) {
          await tx.subscriptionPayment.delete({
            where: { id: transaction.subscriptionPayment.id },
          });
        }

        // D. REVERT CICILAN TUNGGAL UTANG/PIUTANG
        if (transaction.debtPayment && transaction.debtPayment.debt) {
          const debt = transaction.debtPayment.debt;
          const newPaidAmount = Math.max(0, Number(debt.paidAmount) - Number(transaction.debtPayment.amount));
          const newStatus = newPaidAmount <= 0 ? 'UNPAID' : 'PARTIAL';

          await tx.debt.update({
            where: { id: debt.id },
            data: {
              paidAmount: newPaidAmount,
              status: newStatus,
            },
          });

          await tx.debtPayment.delete({
            where: { id: transaction.debtPayment.id },
          });
        }

        // E. HAPUS TRANSAKSI
        await tx.transaction.delete({
          where: { id: txId },
        });
      },
      { maxWait: 10000, timeout: 15000 }
    );

    res.status(200).json({
      success: true,
      message: 'Transaksi dan seluruh siklus data terkait berhasil dibersihkan',
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};