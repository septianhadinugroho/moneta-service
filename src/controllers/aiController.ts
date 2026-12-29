import { Request, Response } from 'express';
import { GoogleGenerativeAI, SchemaType } from '@google/generative-ai';
import prisma from '../config/db.js';
import { getLocalDateParts, getLocalTodayString, getMonthDateRange } from '../utils/dateRange.js';

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

// Helper untuk penundaan (delay)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function generateWithRetry(model: any, contentParts: any) {
  let attempts = 0;
  const maxAttempts = 3;
  while (attempts < maxAttempts) {
    try {
      attempts++;
      return await model.generateContent(contentParts);
    } catch (err: any) {
      const isHighDemand =
        err?.status === 503 || err?.status === 429 || err?.message?.includes('high demand');
      if (isHighDemand && attempts < maxAttempts) {
        await wait(1200 * attempts);
      } else {
        throw err;
      }
    }
  }
  throw new Error('Gagal memproses AI input setelah beberapa kali percobaan');
}

export const parseTransactionAi = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const { text, imageBase64, mimeType, tzOffset } = req.body;

  const hasText = typeof text === 'string' && text.trim().length > 0;
  const hasImage = typeof imageBase64 === 'string' && imageBase64.trim().length > 0;

  if (!hasText && !hasImage) {
    res.status(400).json({ success: false, message: 'Teks atau foto struk wajib diisi' });
    return;
  }

  try {
    const [wallets, categories] = await Promise.all([
      prisma.wallet.findMany({
        where: { userId },
        select: { id: true, name: true, type: true },
      }),
      prisma.category.findMany({
        where: { OR: [{ userId }, { userId: null }] },
        select: { id: true, name: true, type: true },
      }),
    ]);

    const todayStr = getLocalTodayString(tzOffset ?? req.query?.tzOffset);

    const systemInstruction = `
Kamu adalah asisten pengurai transaksi keuangan aplikasi Moneta.
Tugasmu adalah menganalisis teks atau foto struk transaksi pengguna dan mengekstrak semua transaksi yang disebutkan menjadi JSON terstruktur murni dalam array 'transactions'.

Tanggal Hari Ini: ${todayStr}
Daftar Dompet User: ${JSON.stringify(wallets)}
Daftar Kategori User: ${JSON.stringify(categories)}

Aturan Ekstraksi:
- Jika pengguna menyebutkan lebih dari satu transaksi dalam satu kalimat (misal: "beli kopi 25rb gopay sama parkir 5rb cash"), pisahkan menjadi beberapa objek di dalam array 'transactions'.
- Jika hanya satu transaksi atau satu struk belanja, kembalikan array berisi 1 objek.
- 'amount': Angka nominal total pembayaran murni (untuk struk, ambil grand total / total bayar). Contoh "20rb" -> 20000, "1.5jt" -> 1500000.
- 'type': 'EXPENSE' (pengeluaran) atau 'INCOME' (pemasukan). Struk belanja hampir selalu 'EXPENSE'.
- 'walletId': ID dompet yang paling cocok dari daftar berdasarkan teks atau metode pembayaran di struk (null jika tidak ada).
- 'categoryId': ID kategori yang paling cocok dari daftar (null jika tidak ada).
- 'date': Format YYYY-MM-DD (untuk struk tanpa tahun jelas, gunakan tahun dari Tanggal Hari Ini).
- 'notes': Ringkasan nama merchant/toko atau barang transaksi (contoh: "Indomaret", "Kopi Kenangan", "Parkir").
    `;

    const model = genAI.getGenerativeModel({
      model: 'gemini-3.8-flash',
      systemInstruction,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: SchemaType.OBJECT,
          properties: {
            transactions: {
              type: SchemaType.ARRAY,
              items: {
                type: SchemaType.OBJECT,
                properties: {
                  amount: { type: SchemaType.NUMBER, nullable: true },
                  type: { type: SchemaType.STRING },
                  walletId: { type: SchemaType.INTEGER, nullable: true },
                  categoryId: { type: SchemaType.INTEGER, nullable: true },
                  date: { type: SchemaType.STRING, nullable: true },
                  notes: { type: SchemaType.STRING, nullable: true },
                },
                required: ['type'],
              },
            },
          },
          required: ['transactions'],
        } as any,
      },
    });

    const contentParts: any[] = [];
    if (hasImage) {
      const rawBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
      const safeMime =
        typeof mimeType === 'string' && mimeType.startsWith('image/')
          ? mimeType
          : 'image/jpeg';
      contentParts.push({
        inlineData: {
          data: rawBase64,
          mimeType: safeMime,
        },
      });
    }
    contentParts.push(
      hasText
        ? text.trim()
        : 'Ekstrak data transaksi (total nominal, tanggal, kategori, dompet jika terlihat metode pembayaran, dan nama merchant/ringkasan) dari gambar struk belanja ini.'
    );

    const result = await generateWithRetry(model, contentParts);

    const responseText = result.response.text();
    const parsedJson = JSON.parse(responseText || '{}');
    const items = Array.isArray(parsedJson?.transactions) && parsedJson.transactions.length > 0
      ? parsedJson.transactions
      : [parsedJson];

    res.status(200).json({
      success: true,
      message: `Berhasil mengurai ${items.length} transaksi`,
      data: items[0] || {},
      items,
    });
  } catch (error: any) {
    const isOverload = error?.status === 503 || error?.status === 429 || error?.message?.includes('high demand');
    const userMessage = isOverload
      ? 'Server AI sedang sangat padat. Silakan coba tekan tombol sekali lagi.'
      : 'Gagal mengurai teks. Coba gunakan frasa yang lebih jelas.';

    res.status(500).json({
      success: false,
      message: userMessage,
    });
  }
};

export const generateMonthlyAiInsight = async (req: Request, res: Response): Promise<void> => {
  const userId = (req as any).user.id;
  const tzOffset = req.body?.tzOffset ?? req.query?.tzOffset;
  const nowParts = getLocalDateParts(new Date(), tzOffset);

  const targetMonth = Number(req.body?.month || nowParts.month);
  const targetYear = Number(req.body?.year || nowParts.year);

  try {
    const { startDate, endDate } = getMonthDateRange(targetMonth, targetYear, tzOffset);
    const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
    const isCurrentMonth = targetYear === nowParts.year && targetMonth === nowParts.month;
    const daysElapsed = isCurrentMonth ? Math.max(1, nowParts.day) : daysInMonth;
    const daysRemaining = isCurrentMonth ? Math.max(1, daysInMonth - nowParts.day + 1) : 0;

    const [totals, categoryGroups, budgets] = await Promise.all([
      prisma.transaction.groupBy({
        by: ['type'],
        where: {
          userId,
          type: { in: ['INCOME', 'EXPENSE'] },
          date: { gte: startDate, lte: endDate },
        },
        _sum: { amount: true },
      }),
      prisma.transaction.groupBy({
        by: ['categoryId'],
        where: {
          userId,
          type: 'EXPENSE',
          date: { gte: startDate, lte: endDate },
        },
        _sum: { amount: true },
        orderBy: { _sum: { amount: 'desc' } },
        take: 6,
      }),
      prisma.budget.findMany({
        where: { userId, month: targetMonth, year: targetYear },
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);

    const totalIncome = Number(totals.find((t) => t.type === 'INCOME')?._sum.amount || 0);
    const totalExpense = Number(totals.find((t) => t.type === 'EXPENSE')?._sum.amount || 0);

    if (totalIncome === 0 && totalExpense === 0) {
      res.status(200).json({
        success: true,
        data: {
          status: 'HEALTHY',
          headline: 'Belum ada transaksi di periode ini.',
          insights: [
            'Catat pemasukan atau pengeluaran pertamamu di bulan ini agar AI bisa menganalisis pola keuanganmu.',
            'Gunakan fitur AI Quick Parser atau Scan Struk untuk mencatat transaksi dalam hitungan detik.',
            'Atur batas anggaran kategori di menu Anggaran agar pengeluaran lebih terkontrol.',
          ],
          savingTip: 'Mulai catat setiap pengeluaran kecil harian supaya arus kas bulanan terlihat jelas.',
        },
      });
      return;
    }

    const catIds = categoryGroups.map((g) => g.categoryId).filter((id): id is number => id !== null);
    const categories = await prisma.category.findMany({
      where: { id: { in: catIds } },
      select: { id: true, name: true },
    });
    const catMap = new Map(categories.map((c) => [c.id, c.name]));

    const topCategories = categoryGroups.map((g) => ({
      category: g.categoryId ? catMap.get(g.categoryId) || 'Lainnya' : 'Lainnya',
      amount: Number(g._sum.amount || 0),
    }));

    // Hitung spent untuk setiap anggaran bulan ini
    const budgetCatIds = budgets.map((b) => b.categoryId);
    const budgetSpentRows = budgetCatIds.length
      ? await prisma.transaction.groupBy({
          by: ['categoryId'],
          where: {
            userId,
            type: 'EXPENSE',
            categoryId: { in: budgetCatIds },
            date: { gte: startDate, lte: endDate },
          },
          _sum: { amount: true },
        })
      : [];
    const budgetSpentMap = new Map(
      budgetSpentRows.map((r) => [r.categoryId, Number(r._sum.amount || 0)])
    );

    const budgetSummary = budgets.map((b) => ({
      category: b.category?.name || 'Kategori',
      limit: Number(b.limitAmount),
      spent: budgetSpentMap.get(b.categoryId) || 0,
    }));

    const financialSnapshot = {
      periode: `${targetMonth}/${targetYear}`,
      hariBerjalan: daysElapsed,
      sisaHari: daysRemaining,
      totalPemasukan: totalIncome,
      totalPengeluaran: totalExpense,
      selisihBersih: totalIncome - totalExpense,
      rataRataHarian: Math.round(totalExpense / daysElapsed),
      kategoriPengeluaranTerbesar: topCategories,
      anggaranKategori: budgetSummary,
    };

    const model = genAI.getGenerativeModel({
      model: 'gemini-3.8-flash',
      systemInstruction: `
Kamu adalah penasihat keuangan pribadi di aplikasi Moneta.
Analisis ringkasan data keuangan user (dalam Rupiah) dan berikan evaluasi singkat, jujur, ramah, dan konkret dalam bahasa Indonesia.
Aturan output JSON:
- 'status': 'HEALTHY' jika arus kas & anggaran aman, 'WARNING' jika pengeluaran mendekati pemasukan atau anggaran menipis, 'CRITICAL' jika defisit besar atau ada anggaran jebol.
- 'headline': 1 kalimat ringkasan kondisi bulan ini (maksimal 15 kata).
- 'insights': Tepat 3 poin evaluasi singkat yang menyebut angka/kategori nyata dari data.
- 'savingTip': 1 saran hemat paling konkret untuk sisa hari bulan ini (atau bulan depan jika bulan sudah selesai).
      `,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: SchemaType.OBJECT,
          properties: {
            status: { type: SchemaType.STRING },
            headline: { type: SchemaType.STRING },
            insights: {
              type: SchemaType.ARRAY,
              items: { type: SchemaType.STRING },
            },
            savingTip: { type: SchemaType.STRING },
          },
          required: ['status', 'headline', 'insights', 'savingTip'],
        } as any,
      },
    });

    const result = await generateWithRetry(model, [
      `Analisis data keuangan berikut:\n${JSON.stringify(financialSnapshot)}`,
    ]);
    const parsed = JSON.parse(result.response.text() || '{}');

    res.status(200).json({
      success: true,
      data: {
        status: parsed.status || 'HEALTHY',
        headline: parsed.headline || 'Ringkasan keuangan berhasil dianalisis.',
        insights: Array.isArray(parsed.insights) ? parsed.insights.slice(0, 3) : [],
        savingTip: parsed.savingTip || 'Pertahankan pencatatan pengeluaran harian secara konsisten.',
      },
    });
  } catch (error: any) {
    const isOverload = error?.status === 503 || error?.status === 429 || error?.message?.includes('high demand');
    res.status(500).json({
      success: false,
      message: isOverload
        ? 'Server AI sedang padat. Silakan coba lagi sebentar lagi.'
        : 'Gagal menghasilkan analisis AI bulan ini.',
    });
  }
};