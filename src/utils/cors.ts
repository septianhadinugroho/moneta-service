/**
 * Shared CORS origin validator for Express HTTP and Socket.IO.
 * Wildcard *.vercel.app preview origins are only allowed outside production.
 */
export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  if (process.env.NODE_ENV !== 'production' && origin.endsWith('.vercel.app')) {
    return true;
  }
  return false;
}
