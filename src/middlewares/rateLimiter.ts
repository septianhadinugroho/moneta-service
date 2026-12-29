import rateLimit from 'express-rate-limit';

// Menghambat spam request ke endpoint autentikasi
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit
  max: 10, // Maksimal 10 request per IP dalam 15 menit
  message: {
    success: false,
    message: 'Too many requests from this IP, please try again after 15 minutes.'
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Melindungi kuota Gemini API pada endpoint AI Quick Parser
export const aiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit
  max: 30, // Maksimal 30 request per user dalam 15 menit
  keyGenerator: (req) => `user-${(req as any).user?.id || 'anon'}`,
  message: {
    success: false,
    message: 'Terlalu banyak permintaan AI. Silakan tunggu beberapa menit sebelum mencoba lagi.'
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Melindungi seluruh endpoint /api/* dari spam atau request flooding
export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 menit
  max: 300, // Maksimal 300 request per IP dalam 15 menit
  message: {
    success: false,
    message: 'Terlalu banyak permintaan ke server. Silakan tunggu beberapa saat.'
  },
  standardHeaders: true,
  legacyHeaders: false
});