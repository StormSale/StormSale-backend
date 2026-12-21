import cors from 'cors';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { AppConfig } from '../../config/env';

export function corsMiddleware(config: AppConfig): RequestHandler {
  const allowed = new Set(config.corsOrigins);
  return cors({
    origin(origin, callback) {
      // Non-browser clients (curl, server-to-server, health checks) send no Origin.
      if (!origin || allowed.has(origin)) return callback(null, true);
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  });
}

export const securityHeaders = (): RequestHandler => helmet();

const limiter = (windowMs: number, limit: number, skip: boolean) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => skip,
    message: { error: 'Too many requests, please slow down' },
  });

export function rateLimits(config: AppConfig) {
  const off = config.nodeEnv === 'test';
  return {
    global: limiter(60_000, 300, off),
    auth: limiter(60_000, 20, off),
    publicRedirect: limiter(60_000, 120, off),
  };
}
