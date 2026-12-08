import type { Request, Response, NextFunction, RequestHandler } from 'express';

export interface RedisLikeClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { PX?: number }): Promise<unknown>;
  eval?(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface RateLimitConsumeResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
  retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  capacity: number;
  windowMs: number;
  keyPrefix?: string;
  keyGenerator?: (req: Request) => string;
  redisClient?: RedisLikeClient | null;
  now?: () => number;
}

const DEFAULT_WINDOW_MS = 60_000;

export const RATE_LIMIT_PRESETS = {
  publicIp: { capacity: 100, windowMs: DEFAULT_WINDOW_MS, keyPrefix: 'rl:public' },
  shortLinkRedirect: { capacity: 300, windowMs: DEFAULT_WINDOW_MS, keyPrefix: 'rl:shortlink' },
  authenticatedWallet: { capacity: 500, windowMs: DEFAULT_WINDOW_MS, keyPrefix: 'rl:wallet' },
} as const;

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
    return `wallet:${headerWallet.trim().toLowerCase()}`;
  }
  const body = req.body as Record<string, unknown> | undefined;
  if (body) {
    for (const field of ['walletAddress', 'advertiserWallet', 'affiliateWallet', 'recruiterAddress']) {
      const value = body[field];
      if (typeof value === 'string' && value.trim().length > 0) {
        return `wallet:${value.trim().toLowerCase()}`;
      }
    }
  }
  return `ip:${extractClientIp(req)}`;
}

export class TokenBucketStore {
  private readonly memoryBuckets = new Map<string, TokenBucketState>();

  constructor(
    private readonly capacity: number,
    private readonly windowMs: number,
    private readonly redisClient?: RedisLikeClient | null,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private computeNextState(prev: TokenBucketState | undefined, nowMs: number): {
    next: TokenBucketState;
    result: RateLimitConsumeResult;
  } {
    const refillRatePerMs = this.capacity / this.windowMs;
    const current: TokenBucketState = prev
      ? {
          tokens: Math.min(
            this.capacity,
            prev.tokens + Math.max(0, nowMs - prev.lastRefillMs) * refillRatePerMs,
          ),
          lastRefillMs: nowMs,
        }
      : { tokens: this.capacity, lastRefillMs: nowMs };

    if (current.tokens >= 1) {
      const remainingTokens = current.tokens - 1;
      const missingTokens = this.capacity - remainingTokens;
      const resetSeconds = Math.max(1, Math.ceil(missingTokens / (refillRatePerMs * 1000)));
      return {
        next: { tokens: remainingTokens, lastRefillMs: nowMs },
        result: {
          allowed: true,
          limit: this.capacity,
          remaining: Math.floor(remainingTokens),
          resetSeconds,
          retryAfterSeconds: 0,
        },
      };
    }

    const needed = 1 - current.tokens;
    const retryAfterSeconds = Math.max(1, Math.ceil(needed / (refillRatePerMs * 1000)));
    const resetSeconds = Math.max(
      retryAfterSeconds,
      Math.ceil((this.capacity - current.tokens) / (refillRatePerMs * 1000)),
    );

    return {
      next: current,
      result: {
        allowed: false,
        limit: this.capacity,
        remaining: 0,
        resetSeconds,
        retryAfterSeconds,
      },
    };
  }

  private consumeInMemory(key: string): RateLimitConsumeResult {
    const nowMs = this.now();
    const prev = this.memoryBuckets.get(key);
    const { next, result } = this.computeNextState(prev, nowMs);
    this.memoryBuckets.set(key, next);
    return result;
  }

  async consume(key: string): Promise<RateLimitConsumeResult> {
    if (!this.redisClient) {
      return this.consumeInMemory(key);
    }

    try {
      const nowMs = this.now();
      const raw = await this.redisClient.get(key);
      const prev = raw ? (JSON.parse(raw) as TokenBucketState) : undefined;
      const { next, result } = this.computeNextState(prev, nowMs);
      await this.redisClient.set(key, JSON.stringify(next), { PX: this.windowMs * 2 });
      return result;
    } catch {
      // Graceful degradation to in-memory bucket when Redis is unreachable
      return this.consumeInMemory(key);
    }
  }

  clear(): void {
    this.memoryBuckets.clear();
  }
}

export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const {
    capacity,
    windowMs,
    keyPrefix = 'rl',
    keyGenerator = (req) => `ip:${extractClientIp(req)}`,
    redisClient = null,
    now,
  } = options;

  const store = new TokenBucketStore(capacity, windowMs, redisClient, now);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const bucketKey = `${keyPrefix}:${keyGenerator(req)}`;
    const result = await store.consume(bucketKey);

    res.setHeader('RateLimit-Limit', String(result.limit));
    res.setHeader('RateLimit-Remaining', String(result.remaining));
    res.setHeader('RateLimit-Reset', String(result.resetSeconds));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        error: 'Too Many Requests',
        message: 'Rate limit exceeded. Please retry later.',
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }

    next();
  };
}

export function createPublicIpRateLimiter(redisClient?: RedisLikeClient | null): RequestHandler {
  return createRateLimiter({
    ...RATE_LIMIT_PRESETS.publicIp,
    keyGenerator: (req) => `ip:${extractClientIp(req)}`,
    redisClient,
  });
}

export function createShortLinkRateLimiter(redisClient?: RedisLikeClient | null): RequestHandler {
  return createRateLimiter({
    ...RATE_LIMIT_PRESETS.shortLinkRedirect,
    keyGenerator: (req) => `ip:${extractClientIp(req)}`,
    redisClient,
  });
}

export function createWalletRateLimiter(redisClient?: RedisLikeClient | null): RequestHandler {
  return createRateLimiter({
    ...RATE_LIMIT_PRESETS.authenticatedWallet,
    keyGenerator: extractWalletKey,
    redisClient,
  });
}
