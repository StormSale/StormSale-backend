import { NextFunction, Request, Response } from 'express';

export interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface RateLimitStore {
  get(key: string): Promise<TokenBucketState | null>;
  set(key: string, state: TokenBucketState, ttlSeconds: number): Promise<void>;
}

export interface RateLimiterOptions {
  /** Maximum requests allowed per window (bucket capacity). */
  limit: number;
  /** Window duration in milliseconds (default: 60_000ms = 1 minute). */
  windowMs?: number;
  /** Key prefix to isolate limiter tiers. */
  keyPrefix?: string;
  /** Custom key extractor (defaults to client IP). */
  keyGenerator?: (req: Request) => string;
  /** Optional Redis-compatible store; falls back to in-memory on unavailability/error. */
  redisStore?: RateLimitStore;
  /** Optional clock override for deterministic testing. */
  now?: () => number;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { state: TokenBucketState; expiresAtMs: number }>();

  async get(key: string): Promise<TokenBucketState | null> {
    const entry = this.buckets.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAtMs) {
      this.buckets.delete(key);
      return null;
    }
    return entry.state;
  }

  async set(key: string, state: TokenBucketState, ttlSeconds: number): Promise<void> {
    this.buckets.set(key, {
      state,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  clear(): void {
    this.buckets.clear();
  }
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function extractWalletKey(req: Request): string {
  const headerWallet = req.headers['x-wallet-address'];
  if (typeof headerWallet === 'string' && headerWallet.trim().length > 0) {
    return `wallet:${headerWallet.trim()}`;
  }
  const body = req.body as Record<string, unknown> | undefined;
  if (body && typeof body.walletAddress === 'string' && body.walletAddress.trim().length > 0) {
    return `wallet:${body.walletAddress.trim()}`;
  }
  return `ip:${extractClientIp(req)}`;
}

export function createTokenBucketRateLimiter(options: RateLimiterOptions) {
  const limit = options.limit;
  const windowMs = options.windowMs ?? 60_000;
  const refillRatePerMs = limit / windowMs;
  const keyPrefix = options.keyPrefix ?? 'rl';
  const keyGenerator = options.keyGenerator ?? ((req: Request) => `ip:${extractClientIp(req)}`);
  const fallbackStore = new InMemoryRateLimitStore();
  const nowFn = options.now ?? (() => Date.now());
  const ttlSeconds = Math.max(1, Math.ceil((windowMs * 2) / 1000));

  async function readState(key: string): Promise<{ state: TokenBucketState | null; usingFallback: boolean }> {
    if (options.redisStore) {
      try {
        const state = await options.redisStore.get(key);
        return { state, usingFallback: false };
      } catch {
        // Graceful degradation to in-memory store when Redis is unreachable
      }
    }
    return { state: await fallbackStore.get(key), usingFallback: true };
  }

  async function writeState(key: string, state: TokenBucketState, usingFallback: boolean): Promise<void> {
    if (!usingFallback && options.redisStore) {
      try {
        await options.redisStore.set(key, state, ttlSeconds);
        return;
      } catch {
        // Fall through to in-memory fallback
      }
    }
    await fallbackStore.set(key, state, ttlSeconds);
  }

  return async function rateLimiterMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const key = `${keyPrefix}:${keyGenerator(req)}`;
    const now = nowFn();

    const { state: existing, usingFallback } = await readState(key);
    let tokens = limit;
    let lastRefillMs = now;

    if (existing) {
      const elapsedMs = Math.max(0, now - existing.lastRefillMs);
      tokens = Math.min(limit, existing.tokens + elapsedMs * refillRatePerMs);
      lastRefillMs = now;
    }

    const allowed = tokens >= 1;
    if (allowed) {
      tokens -= 1;
    }

    const remaining = Math.max(0, Math.floor(tokens));
    const missingTokens = Math.max(0, limit - tokens);
    const resetSeconds = Math.ceil(missingTokens / refillRatePerMs / 1000);
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil((1 - tokens) / refillRatePerMs / 1000));

    await writeState(key, { tokens, lastRefillMs }, usingFallback);

    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (!allowed) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'Too Many Requests',
        retryAfter: retryAfterSeconds,
      });
      return;
    }

    next();
  };
}

export const RATE_LIMIT_TIERS = {
  PUBLIC_PER_MINUTE: 100,
  SHORT_LINK_PER_MINUTE: 300,
  WALLET_PER_MINUTE: 500,
} as const;

/** Public API endpoints: 100 requests per minute per IP. */
export const publicRateLimiter = (redisStore?: RateLimitStore) =>
  createTokenBucketRateLimiter({
    limit: RATE_LIMIT_TIERS.PUBLIC_PER_MINUTE,
    windowMs: 60_000,
    keyPrefix: 'rl:public',
    redisStore,
  });

/** Short link redirect endpoints: 300 requests per minute per IP. */
export const shortLinkRateLimiter = (redisStore?: RateLimitStore) =>
  createTokenBucketRateLimiter({
    limit: RATE_LIMIT_TIERS.SHORT_LINK_PER_MINUTE,
    windowMs: 60_000,
    keyPrefix: 'rl:shortlink',
    redisStore,
  });

/** Authenticated user endpoints: 500 requests per minute per wallet. */
export const walletRateLimiter = (redisStore?: RateLimitStore) =>
  createTokenBucketRateLimiter({
    limit: RATE_LIMIT_TIERS.WALLET_PER_MINUTE,
    windowMs: 60_000,
    keyPrefix: 'rl:wallet',
    keyGenerator: extractWalletKey,
    redisStore,
  });
