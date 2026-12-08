import crypto from 'crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';

export interface ThrottleRedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { PX?: number }): Promise<unknown>;
  pTTL?(key: string): Promise<number>;
}

export interface SubnetThrottleOptions {
  cooldownMs?: number;
  redisClient?: ThrottleRedisClient | null;
  now?: () => number;
}

const DEFAULT_COOLDOWN_MS = 10_000;

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || '0.0.0.0';
}

export function extractSubnetPrefix(rawIp: string): string {
  const ip = rawIp.replace(/^::ffff:/i, '').trim();
  const ipv4Parts = ip.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d+$/.test(p))) {
    return `${ipv4Parts[0]}.${ipv4Parts[1]}.${ipv4Parts[2]}.0/24`;
  }
  // IPv6 fallback: group by /48 prefix (first 3 hextets)
  const ipv6Parts = ip.split(':').filter((p) => p.length > 0);
  if (ipv6Parts.length >= 3) {
    return `${ipv6Parts.slice(0, 3).join(':')}::/48`;
  }
  return `${ip}/128`;
}

export function hashSubnetKey(rawIp: string): string {
  const subnet = extractSubnetPrefix(rawIp);
  const hash = crypto.createHash('sha256').update(subnet).digest('hex').slice(0, 32);
  return `throttle:subnet:${hash}`;
}

export class SubnetCooldownStore {
  private readonly memoryExpires = new Map<string, number>();

  constructor(
    private readonly cooldownMs: number = DEFAULT_COOLDOWN_MS,
    private readonly redisClient?: ThrottleRedisClient | null,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private checkInMemory(key: string): { allowed: boolean; retryAfterSeconds: number } {
    const nowMs = this.now();
    const expiresAt = this.memoryExpires.get(key);
    if (expiresAt !== undefined && expiresAt > nowMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((expiresAt - nowMs) / 1000)),
      };
    }
    this.memoryExpires.set(key, nowMs + this.cooldownMs);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  async checkAndLock(key: string): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    if (!this.redisClient) {
      return this.checkInMemory(key);
    }

    try {
      const existing = await this.redisClient.get(key);
      if (existing !== null) {
        let retryAfterSeconds = Math.max(1, Math.ceil(this.cooldownMs / 1000));
        if (this.redisClient.pTTL) {
          const ttlMs = await this.redisClient.pTTL(key);
          if (ttlMs > 0) {
            retryAfterSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
          }
        }
        return { allowed: false, retryAfterSeconds };
      }

      await this.redisClient.set(key, '1', { PX: this.cooldownMs });
      return { allowed: true, retryAfterSeconds: 0 };
    } catch {
      return this.checkInMemory(key);
    }
  }
}

export function createSubnetThrottleMiddleware(
  options: SubnetThrottleOptions = {},
): RequestHandler {
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const store = new SubnetCooldownStore(cooldownMs, options.redisClient ?? null, options.now);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ip = extractClientIp(req);
    const key = hashSubnetKey(ip);
    const decision = await store.checkAndLock(key);

    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.status(429).json({
        error: 'Too Many Requests',
        message: 'Conversion velocity cooldown active for this IP subnet.',
        retryAfterSeconds: decision.retryAfterSeconds,
      });
      return;
    }

    next();
  };
}
