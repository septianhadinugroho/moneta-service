import type { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';

let io: SocketIOServer | null = null;

interface JwtPayload {
  id: number;
  email?: string;
}

export function initSocketServer(httpServer: HttpServer, allowedOrigins: string[]): SocketIOServer {
  if (io) return io;

  io = new SocketIOServer(httpServer, {
    path: '/api/socket.io',
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        if (origin.endsWith('.vercel.app')) return callback(null, true);
        return callback(new Error('CORS policy violation: Access denied'));
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      credentials: true,
    },
  });

  io.use((socket: Socket, next) => {
    try {
      const authHeader = socket.handshake.headers.authorization;
      const rawToken =
        (socket.handshake.auth?.token as string | undefined) ||
        (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : undefined);

      if (!rawToken) {
        return next(new Error('Authentication error: Token missing'));
      }

      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return next(new Error('Server JWT configuration missing'));
      }

      const decoded = jwt.verify(rawToken, secret) as JwtPayload;
      if (!decoded?.id) {
        return next(new Error('Authentication error: Invalid token'));
      }

      socket.data.userId = Number(decoded.id);
      return next();
    } catch {
      return next(new Error('Authentication error: Invalid or expired token'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const userId = socket.data.userId as number | undefined;
    if (userId) {
      socket.join(`user:${userId}`);
    }
  });

  return io;
}

export function emitNotificationToUser(
  userId: number,
  notification: unknown,
  unreadCount: number
): void {
  if (!io) return;
  io.to(`user:${userId}`).emit('notification:new', {
    notification,
    unreadCount,
  });
}

export function emitUnreadCountToUser(userId: number, unreadCount: number): void {
  if (!io) return;
  io.to(`user:${userId}`).emit('notification:unread-count', {
    unreadCount,
  });
}
