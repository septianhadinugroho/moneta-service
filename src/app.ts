import http from 'http';
import express, { Application, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import walletRoutes from './routes/walletRoutes.js';
import transactionRoutes from './routes/transactionRoutes.js';
import categoryRoutes from './routes/categoryRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import budgetRoutes from './routes/budgetRoutes.js';
import reportRouter from './routes/reportRoutes.js';
import goalRoutes from './routes/goalRoutes.js';
import subscriptionRoutes from './routes/subscriptionRoutes.js';
import debtRoutes from './routes/debtRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import { startBillReminderScheduler } from './services/pushService.js';
import { initSocketServer } from './services/socketService.js';

dotenv.config();

const app: Application = express();
const PORT = process.env.PORT || 3000;

// Percayai reverse proxy (Vercel/Nginx/Railway) agar rate limiter membaca IP client yang benar
app.set('trust proxy', 1);

// 1. Security Headers via Helmet
app.use(helmet());

// 2. CORS Policy Configuration
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://43.163.100.135:3001',
  ...(process.env.CLIENT_ORIGIN ? process.env.CLIENT_ORIGIN.split(',') : [])
];

app.use(
  cors({
    origin: (origin, callback) => {
      // 1. Bolehkan jika tidak ada origin (Postman/Server-to-Server)
      if (!origin) return callback(null, true);

      // 2. Bolehkan jika terdaftar di allowedOrigins
      if (allowedOrigins.includes(origin)) return callback(null, true);

      // 3. Bolehkan SEMUA domain Vercel (*.vercel.app) biar gak ke-block saat preview/deploy
      if (origin.endsWith('.vercel.app')) return callback(null, true);

      // Jika tidak memenuhi syarat di atas -> Tolak
      return callback(new Error('CORS policy violation: Access denied'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
  })
);

// 3. Body Parser Limiter (Izinkan payload gambar struk lebih besar khusus /api/transactions/parse-ai)
app.use('/api/transactions/parse-ai', express.json({ limit: '3mb' }));
app.use(express.json({ limit: '10kb' }));

// 4. Health Check Route
app.get('/', (req: Request, res: Response) => {
  res.status(200).json({
    status: 'success',
    message: 'Server Express + Prisma + MySQL active & secure! 🚀'
  });
});

// 5. API Routes
app.use('/api/auth', authRoutes);
app.use('/api', userRoutes);
app.use('/api/wallets', walletRoutes)
app.use('/api/categories', categoryRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/budgets', budgetRoutes);
app.use('/api/reports', reportRouter);
app.use('/api/goals', goalRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/debts', debtRoutes);
app.use('/api/notifications', notificationRoutes);

// 6. 404 Handler untuk Route Tidak Ditemukan
app.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: 'Endpoint route not found'
  });
});

// 7. Global Error Handler (Cegah leak stack trace ke client)
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  console.error('Unhandled Server Error:', err.stack || err.message);
  res.status(err.status || 500).json({
    success: false,
    message: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message
  });
});

const httpServer = http.createServer(app);
initSocketServer(httpServer, allowedOrigins);

httpServer.listen(PORT, () => {
  console.log(`Server running securely on http://localhost:${PORT}`);
  startBillReminderScheduler();
});

export default app;