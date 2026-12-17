import { Request, Response } from 'express';
import { GoogleGenerativeAI, SchemaType } from '@google/generative-ai';
import prisma from '../config/db.js';
import { getLocalTodayString } from '../utils/dateRange.js';

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

// Helper untuk penundaan (delay)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
Tugasmu adalah menganalisis teks transaksi pengguna dan mengekstrak datanya menjadi JSON terstruktur murni.

Tanggal Hari Ini: ${todayStr}
Daftar Dompet User: ${JSON.stringify(wallets)}
Daftar Kategori User: ${JSON.stringify(categories)}

Aturan Ekstraksi:
- 'amount': Angka nominal total pembayaran murni (untuk struk, ambil grand total / total bayar). Contoh "20rb" -> 20000, "1.5jt" -> 1500000.
- 'type': 'EXPENSE' (pengeluaran) atau 'INCOME' (pemasukan). Struk belanja hampir selalu 'EXPENSE'.
- 'walletId': ID dompet yang paling cocok dari daftar berdasarkan teks atau metode pembayaran di struk (null jika tidak ada).
- 'categoryId': ID kategori yang paling cocok dari daftar (null jika tidak ada).
- 'date': Format YYYY-MM-DD (untuk struk tanpa tahun jelas, gunakan tahun dari Tanggal Hari Ini).
- 'notes': Ringkasan nama merchant/toko atau barang transaksi (contoh: "Indomaret", "Kopi Kenangan").
    `;

    const model = genAI.getGenerativeModel({
      model: 'gemini-3.8-flash',
      systemInstruction,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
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

    // AUTO-RETRY LOGIC (Maksimal 3x percobaan)
    let attempts = 0;
    const maxAttempts = 3;
    let result = null;

    while (attempts < maxAttempts) {
      try {
        attempts++;
        result = await model.generateContent(contentParts);
        break; // Jika berhasil, keluar dari loop
      } catch (err: any) {
        const isHighDemand = err?.status === 503 || err?.status === 429 || err?.message?.includes('high demand');
        if (isHighDemand && attempts < maxAttempts) {
        //   console.warn(`[AI Parsing] Server busy/high demand. Retrying attempt ${attempts}/${maxAttempts}...`);
          await wait(1200 * attempts); // Tunggu 1.2 detik, lalu 2.4 detik
        } else {
          throw err; // Lempar error jika bukan 503/429 atau kuota retry habis
        }
      }
    }

    if (!result) throw new Error('Gagal memproses AI input setelah beberapa kali percobaan');

    const responseText = result.response.text();
    const parsedData = JSON.parse(responseText || '{}');

    res.status(200).json({
      success: true,
      message: 'Berhasil mengurai transaksi',
      data: parsedData,
    });
  } catch (error: any) {
    // console.error('Error AI Parsing:', error);
    
    // Pesan error ramah pengguna jika AI masih sibuk setelah 3x retry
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