import type { CorsOptions } from 'cors';
import type { NextFunction, Request, Response } from 'express';

const ALLOWED_EXACT_ORIGINS = new Set([
  'https://stormsale.io',
  'http://localhost:3000',
  'https://localhost:3000',
]);

export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // non-browser / server-to-server requests
  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    return parsed.hostname.endsWith('.stormsale.io') && parsed.hostname.length > '.stormsale.io'.length;
  } catch {
    return false;
  }
}

export const strictCorsOptions: CorsOptions = {
  origin(origin, callback) {
    if (isAllowedOrigin(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`Origin not allowed by CORS: ${origin}`));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
};

/**
 * Enforces standard Helmet-equivalent HTTP security headers (CSP, X-Frame-Options,
 * HSTS, X-Content-Type-Options, Referrer-Policy, X-DNS-Prefetch-Control).
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.removeHeader('X-Powered-By');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'",
  );
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
}
