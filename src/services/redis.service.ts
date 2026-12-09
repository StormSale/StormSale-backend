export interface RedisSortedSetClient {
  zadd(key: string, score: number, member: string): Promise<number>;
  zremrangebyscore(key: string, min: number, max: number): Promise<number>;
  zcard(key: string): Promise<number>;
  expire?(key: string, seconds: number): Promise<number>;
}

export class InMemorySortedSetStore implements RedisSortedSetClient {
  private readonly sets = new Map<string, Map<string, number>>();
  private readonly maxEntriesPerKey: number;

  constructor(maxEntriesPerKey = 10_000) {
    this.maxEntriesPerKey = maxEntriesPerKey;
  }

  async zadd(key: string, score: number, member: string): Promise<number> {
    let bucket = this.sets.get(key);
    if (!bucket) {
      bucket = new Map<string, number>();
      this.sets.set(key, bucket);
    }
    const existed = bucket.has(member);
    bucket.set(member, score);

    if (bucket.size > this.maxEntriesPerKey) {
      const oldest = [...bucket.entries()].sort((a, b) => a[1] - b[1]);
      const excess = bucket.size - this.maxEntriesPerKey;
      for (let i = 0; i < excess; i++) {
        bucket.delete(oldest[i][0]);
      }
    }
    return existed ? 0 : 1;
  }

  async zremrangebyscore(key: string, min: number, max: number): Promise<number> {
    const bucket = this.sets.get(key);
    if (!bucket) return 0;
    let removed = 0;
    for (const [member, score] of bucket.entries()) {
      if (score >= min && score <= max) {
        bucket.delete(member);
        removed++;
      }
    }
    if (bucket.size === 0) this.sets.delete(key);
    return removed;
  }

  async zcard(key: string): Promise<number> {
    return this.sets.get(key)?.size ?? 0;
  }
}

export const VELOCITY_WINDOW_SECONDS = 60;

export class VelocityTrackerService {
  private readonly store: RedisSortedSetClient;
  private readonly windowSeconds: number;

  constructor(store: RedisSortedSetClient = new InMemorySortedSetStore(), windowSeconds = VELOCITY_WINDOW_SECONDS) {
    this.store = store;
    this.windowSeconds = windowSeconds;
  }

  public buildKey(affiliateAddress: string, campaignId: string): string {
    return `velocity:${affiliateAddress.trim().toLowerCase()}:${campaignId.trim()}`;
  }

  async recordAndGetVelocity(
    affiliateAddress: string,
    campaignId: string,
    timestampMs = Date.now(),
    eventId?: string
  ): Promise<number> {
    const key = this.buildKey(affiliateAddress, campaignId);
    const nowSec = Math.floor(timestampMs / 1000);
    const cutoffSec = nowSec - this.windowSeconds;
    const member = eventId || `${nowSec}:${Math.random().toString(36).slice(2, 10)}`;

    await this.store.zremrangebyscore(key, Number.NEGATIVE_INFINITY, cutoffSec);
    await this.store.zadd(key, nowSec, member);
    if (this.store.expire) {
      await this.store.expire(key, this.windowSeconds + 10);
    }
    return this.store.zcard(key);
  }

  async getCurrentVelocity(affiliateAddress: string, campaignId: string, timestampMs = Date.now()): Promise<number> {
    const key = this.buildKey(affiliateAddress, campaignId);
    const nowSec = Math.floor(timestampMs / 1000);
    const cutoffSec = nowSec - this.windowSeconds;
    await this.store.zremrangebyscore(key, Number.NEGATIVE_INFINITY, cutoffSec);
    return this.store.zcard(key);
  }
}

export const defaultVelocityTracker = new VelocityTrackerService();
