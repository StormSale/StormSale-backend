import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

export const DEFAULT_COOLDOWN_SECONDS = 10;

export interface ThrottleStore {
  /**
   * Atomically sets key with TTL if absent. Returns true if key was set (allowed),
   * or false if key already exists (throttled).
   */
  acquire(key: string, ttlSeconds: number): Promise<boolean>;
  /** Remaining TTL in seconds, or 0 if expired/absent. */
  ttl(key: string): Promise<number>;
}

export interface RedisLikeClient {
  set(key: string, value: string, mode: 'EX', duration: number, flag: 'NX'): Promise<string | null>;
  ttl(key: string): Promise<number>;
}

export function createRedisThrottleStore(redis: RedisLikeClient): ThrottleStore {
  return {
    async acquire(key: string, ttlSeconds: number): Promise<boolean> {
      const res = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
      return res === 'OK';
    },
    async ttl(key: string): Promise<number> {
      const remaining = await redis.ttl(key);
      return remaining > 0 ? remaining : 0;
    },
  };
}

export class InMemoryThrottleStore implements ThrottleStore {
  private readonly entries = new Map<string, number>();

  constructor(private readonly nowFn: () => number = () => Date.now()) {}

  async acquire(key: string, ttlSeconds: number): Promise<boolean> {
    const now = this.nowFn();
    const expiresAt = this.entries.get(key);
    if (expiresAt !== undefined && expiresAt > now) {
      return false;
    }
    this.entries.set(key, now + ttlSeconds * 1000);
    return true;
  }

  async ttl(key: string): Promise<number> {
    const now = this.nowFn();
    const expiresAt = this.entries.get(key);
    if (expiresAt === undefined || expiresAt <= now) {
      this.entries.delete(key);
      return 0;
    }
    return Math.ceil((expiresAt - now) / 1000);
  }
}

/**
 * Extracts the /24 IPv4 subnet (or /48 IPv6 prefix fallback) from a client IP.
 */
export function extractSubnetPrefix(rawIp: string): string {
  const first = rawIp.split(',')[0].trim();
  const normalized = first.startsWith('::ffff:') ? first.slice(7) : first;
  const ipv4Parts = normalized.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
    return `${ipv4Parts[0]}.${ipv4Parts[1]}.${ipv4Parts[2]}.0/24`;
  }
  const ipv6Parts = normalized.split(':').filter(Boolean);
  if (ipv6Parts.length >= 3) {
    return `${ipv6Parts.slice(0, 3).join(':')}::/48`;
  }
  return normalized || 'unknown';
}

export function hashSubnet(rawIp: string): string {
  const prefix = extractSubnetPrefix(rawIp);
  return crypto.createHash('sha256').update(prefix).digest('hex').slice(0, 32);
}

export function buildSubnetThrottleKey(rawIp: string): string {
  return `throttle:subnet:${hashSubnet(rawIp)}`;
}

export interface SubnetThrottleOptions {
  cooldownSeconds?: number;
  store?: ThrottleStore;
}

/**
 * Express middleware enforcing a per-/24-subnet cooldown on conversion requests.
 * Rejects rapid bursts from the same /24 subnet with HTTP 429 Too Many Requests.
 */
export function subnetCooldownThrottle(options: SubnetThrottleOptions = {}) {
  const cooldownSeconds = options.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS;
  const store = options.store ?? new InMemoryThrottleStore();

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const forwarded = req.headers?.['x-forwarded-for'];
    const rawIp =
      (typeof forwarded === 'string' ? forwarded : Array.isArray(forwarded) ? forwarded[0] : undefined) ||
      req.ip ||
      req.socket?.remoteAddress ||
      '127.0.0.1';

    const key = buildSubnetThrottleKey(rawIp);
    const allowed = await store.acquire(key, cooldownSeconds);

    if (!allowed) {
      const retryAfter = Math.max(1, (await store.ttl(key)) || cooldownSeconds);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Too Many Requests',
        message: `Conversion velocity cooldown active for subnet; retry after ${retryAfter}s`,
        retryAfterSeconds: retryAfter,
      });
      return;
    }

    next();
  };
}
