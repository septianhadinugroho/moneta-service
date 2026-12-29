# 💸 Moneta Service — Personal Finance REST API & Real-Time Socket

Backend REST API dan server WebSocket untuk aplikasi keuangan pribadi **Moneta** ([https://moneta.my.id](https://moneta.my.id)), dibangun menggunakan **Express.js 5**, **Socket.IO**, **TypeScript**, **Prisma ORM**, dan **MySQL 8**.

---

## ✨ Fitur Utama

- **Autentikasi & Keamanan**
  - Registrasi manual dengan verifikasi OTP 6-digit via email (`crypto.randomInt`).
  - Login dengan pengecekan `isVerified`, serta **Google OAuth 2.0** (`google-auth-library`).
  - Lupa password & ubah email terverifikasi OTP.
  - Rate limiter berlapis (`authRateLimiter` untuk `/api/auth`, `aiRateLimiter` untuk endpoint AI, dan `apiRateLimiter` global untuk `/api/*` dengan `trust proxy`).
  - Validasi CORS terpusat (`isOriginAllowed`): domain wildcard `*.vercel.app` hanya diizinkan di luar production (`NODE_ENV !== 'production'`).
  - Middleware JWT (`authenticateToken`) + verifikasi kepemilikan resource (`verifyUserWallet`, `verifyUserCategory`) untuk mencegah IDOR.
- **Manajemen Keuangan Lengkap**
  - **Multi-Dompet & Transfer**: Cash, Bank, E-Wallet, E-Money, Investment, dengan update saldo atomik (`prisma.$transaction`).
  - **Transaksi, Multi-Transaksi AI & Scan Struk**: Pemasukan, pengeluaran, transfer, detail transaksi (`GET /api/transactions/:id`), plus endpoint `/api/transactions/parse-ai` berbasis **Google Gemini** (mendukung multi-transaksi dalam 1 kalimat & foto struk belanja).
  - **Dashboard, Statistik & AI Insight**: `/api/dashboard/summary`, `/api/dashboard/stats`, dan `POST /api/dashboard/ai-insight` untuk evaluasi keuangan bulanan berbasis AI, dengan dukungan `tzOffset` (WIB / timezone klien).
  - **Anggaran Bulanan**: Kalkulasi pemakaian per kategori dalam 1 query `groupBy` + fitur salin anggaran bulan lalu (`POST /api/budgets/copy-previous`).
  - **Tagihan Rutin & Langganan**: Pelacakan pembayaran bulanan anti double-pay, pilih dompet saat bayar, serta sinkronisasi otomatis saldo & transaksi jika dompet tagihan yang sudah lunas bulan ini diubah.
  - **Utang & Piutang**: Catat pinjaman/utang, pembayaran cicilan, dan rollback atomik saat transaksi dihapus.
  - **Target Impian & Laporan Email**: Pengelolaan target tabungan serta pengiriman lampiran PDF laporan keuangan via **Nodemailer**.
- **Real-Time Notification (Socket.IO + Web Push VAPID)**
  - **Socket.IO** (`/api/socket.io` dengan autentikasi JWT di handshake) untuk mengirim notifikasi in-app (`notification:new`) dan sinkronisasi jumlah belum dibaca (`notification:unread-count`) secara real-time.
  - **In-App Notification Inbox** (`Notification` model): simpan riwayat notifikasi, filter per tipe/status baca, tandai dibaca, dan hapus.
  - **Web Push (`web-push`, `urgency: 'high'`)**: notifikasi transaksi baru, peringatan anggaran **80%** & **100%**, serta scheduler harian (`08:00 WIB`) untuk pengingat jatuh tempo **Tagihan Rutin**, **Utang/Piutang**, ringkasan mingguan/bulanan, dan **auto-cleanup** notifikasi terbaca (>30 hari).

---

## 🛠️ Tech Stack

| Kategori | Teknologi |
|---|---|
| Runtime | Node.js 22 |
| Framework | Express.js 5 |
| Real-Time | Socket.IO (`socket.io`) |
| Bahasa | TypeScript |
| Database | MySQL 8.0 |
| ORM | Prisma (`@prisma/client`) |
| Autentikasi | JWT (`jsonwebtoken`), `bcryptjs`, `google-auth-library` |
| AI | `@google/generative-ai` (Gemini) |
| Push Notification | `web-push` (VAPID) |
| Email | `nodemailer` |
| Keamanan | `helmet`, `cors`, `express-rate-limit` |
| Deployment | Docker (`node:22-alpine`) di VPS |

---

## 📁 Struktur Proyek

```text
moneta-service/
├── prisma/
│   └── schema.prisma               # Model User, Wallet, Category, Transaction, Budget, Goal, Subscription, Debt, PushSubscription, Notification
├── src/
│   ├── config/
│   │   ├── db.ts                   # Singleton PrismaClient
│   │   └── mailer.ts               # Konfigurasi & template email Nodemailer
│   ├── controllers/                # ai, auth, budget, category, dashboard, debt, goal, notification, report, subscription, transaction, user, wallet
│   ├── middlewares/
│   │   ├── authMiddleware.ts       # Verifikasi JWT
│   │   └── rateLimiter.ts          # Rate limiter (auth, AI, dan global /api)
│   ├── routes/                     # Router per domain fitur
│   ├── services/
│   │   ├── notificationInboxService.ts # Simpan notifikasi ke MySQL & emit via Socket.IO
│   │   ├── pushService.ts          # Web Push sender, scheduler harian, & cleanup notifikasi lama
│   │   └── socketService.ts        # Server Socket.IO (/api/socket.io)
│   ├── utils/
│   │   ├── cors.ts                 # Validator origin CORS bersama (Express & Socket.IO)
│   │   ├── dateRange.ts            # Kalkulasi rentang tanggal & bulan sesuai tzOffset klien
│   │   ├── jwt.ts                  # Pengambilan JWT_SECRET yang aman
│   │   └── ownership.ts            # Validasi kepemilikan wallet & kategori
│   └── app.ts                      # Entry point Express, HTTP + Socket.IO server & startup scheduler
├── scripts/
│   └── backup-db.sh                # Skrip backup harian MySQL terkompresi
├── .env.example
├── Dockerfile
├── package.json
└── tsconfig.json
```

---

## 🔑 Environment Variables (`.env`)

Salin `.env.example` menjadi `.env` dan sesuaikan nilainya:

```env
PORT=3000
NODE_ENV=production

DATABASE_URL="mysql://<user>:<password>@<host>:<port>/<dbname>"
JWT_SECRET=your_super_secret_jwt_key_here
GOOGLE_CLIENT_ID=your_google_client_id_here.apps.googleusercontent.com

SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your_email@gmail.com
SMTP_PASS=your_gmail_app_password

CLIENT_ORIGIN=http://localhost:3000,http://localhost:3001,https://moneta.my.id
GEMINI_API_KEY=your_gemini_api_key_here

# Generate sekali via: npx web-push generate-vapid-keys
VAPID_PUBLIC_KEY=your_vapid_public_key_here
VAPID_PRIVATE_KEY=your_vapid_private_key_here
VAPID_SUBJECT=mailto:admin@moneta.my.id
```

---

## 📑 Ringkasan Endpoint API

Semua endpoint di bawah (kecuali `/api/auth/*` publik dan `GET /`) memerlukan header `Authorization: Bearer <token>`.

| Modul | Endpoint |
|---|---|
| Auth | `POST /api/auth/register`, `/verify-otp`, `/resend-otp`, `/login`, `/google`, `/forgot-password`, `/reset-password` |
| Akun | `GET /api/users/me`, `PUT /api/auth/profile`, `/verify-new-email`, `/change-password`, `DELETE /api/auth/account` |
| Dashboard & AI | `GET /api/dashboard/summary`, `GET /api/dashboard/stats`, `POST /api/dashboard/ai-insight` |
| Transaksi & AI | `GET/POST /api/transactions`, `GET/PUT/DELETE /api/transactions/:id`, `POST /api/transactions/parse-ai` |
| Dompet | `GET/POST /api/wallets`, `PUT/DELETE /api/wallets/:id` |
| Kategori | `GET/POST /api/categories`, `PUT/DELETE /api/categories/:id` |
| Anggaran | `GET/POST /api/budgets`, `POST /api/budgets/copy-previous`, `PUT/DELETE /api/budgets/:id` |
| Impian | `GET/POST /api/goals`, `PUT/DELETE /api/goals/:id` |
| Tagihan | `GET/POST /api/subscriptions`, `PUT/DELETE /api/subscriptions/:id`, `POST /api/subscriptions/:id/pay` |
| Utang/Piutang | `GET/POST /api/debts`, `PUT/DELETE /api/debts/:id`, `POST /api/debts/:id/pay` |
| Notifikasi | `GET /api/notifications`, `/unread-count`, `PATCH /read-all`, `/:id/read`, `DELETE /read`, `/:id`, `GET /vapid-public-key`, `GET/PUT /preferences`, `POST /subscribe`, `/unsubscribe`, `/test` |
| Laporan | `POST /api/reports/send-email` |

---

## 🚦 Menjalankan Secara Lokal

```bash
npm install
npx prisma generate
npx prisma db push
npm run dev
```

Untuk build produksi:

```bash
npm run build
npm start
```
