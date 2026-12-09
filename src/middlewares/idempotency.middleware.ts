import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const IDEMPOTENT_REPLAY_HEADER = 'Idempotent-Replay';
export const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 24 * 3600;

export interface CachedIdempotentResponse {
  statusCode: number;
  body: unknown;
  requestHash: string;
  cachedAtMs: number;
}

export interface IdempotencyStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, { value: string; expiresAtMs: number }>();
  private readonly nowProvider: () => number;

  constructor(nowProvider: () => number = () => Date.now()) {
    this.nowProvider = nowProvider;
  }

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.nowProvider() >= entry.expiresAtMs) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, {
      value,
      expiresAtMs: this.nowProvider() + ttlSeconds * 1000
    });
  }
}

export function computeRequestBodyHash(body: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(body ?? {}), 'utf8')
    .digest('hex');
}

export function idempotencyMiddleware(options: {
  store?: IdempotencyStore;
  ttlSeconds?: number;
  keyPrefix?: string;
  requireHeader?: boolean;
} = {}) {
  const store = options.store ?? new InMemoryIdempotencyStore();
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_IDEMPOTENCY_TTL_SECONDS;
  const keyPrefix = options.keyPrefix ?? 'stormsale:idempotency:';
  const requireHeader = options.requireHeader ?? false;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawKey = req.header(IDEMPOTENCY_KEY_HEADER);
      const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';

      if (!idempotencyKey) {
        if (requireHeader) {
          res.status(400).json({ error: `${IDEMPOTENCY_KEY_HEADER} header is required` });
          return;
        }
        next();
        return;
      }

      if (idempotencyKey.length > 255) {
        res.status(400).json({ error: `${IDEMPOTENCY_KEY_HEADER} exceeds 255 characters` });
        return;
      }

      const cacheKey = `${keyPrefix}${idempotencyKey}`;
      const requestHash = computeRequestBodyHash(req.body);
      const cachedRaw = await store.get(cacheKey);

      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as CachedIdempotentResponse;
        if (cached.requestHash !== requestHash) {
          res.status(409).json({
            error: 'Idempotency-Key reused with a different request payload'
          });
          return;
        }
        res.setHeader(IDEMPOTENT_REPLAY_HEADER, 'true');
        res.status(cached.statusCode).json(cached.body);
        return;
      }

      const originalJson = res.json.bind(res);
      res.json = ((payload: unknown) => {
        const statusCode = res.statusCode || 200;
        if (statusCode >= 200 && statusCode < 500) {
          const entry: CachedIdempotentResponse = {
            statusCode,
            body: payload,
            requestHash,
            cachedAtMs: Date.now()
          };
          void store.set(cacheKey, JSON.stringify(entry), ttlSeconds);
        }
        return originalJson(payload);
      }) as Response['json'];

      next();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Idempotency check failed';
      res.status(500).json({ error: message });
    }
  };
}
