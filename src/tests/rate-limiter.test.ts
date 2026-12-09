import assert from 'assert';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import {
  createTokenBucketRateLimiter,
  extractWalletKey,
  RATE_LIMIT_TIERS,
  RateLimitStore,
} from '../middlewares/rateLimiter.middleware';

async function runRateLimiterTests(): Promise<void> {
  // 1. Verify configured tier limits
  assert.strictEqual(RATE_LIMIT_TIERS.PUBLIC_PER_MINUTE, 100);
  assert.strictEqual(RATE_LIMIT_TIERS.SHORT_LINK_PER_MINUTE, 300);
  assert.strictEqual(RATE_LIMIT_TIERS.WALLET_PER_MINUTE, 500);

  // 2. Test IP-based token bucket headers & 429 Retry-After enforcement
  let nowMs = 1_700_000_000_000;
  const app = express();
  app.use(express.json());
  app.get(
    '/public',
    createTokenBucketRateLimiter({
      limit: 2,
      windowMs: 60_000,
      keyPrefix: 'test:public',
      now: () => nowMs,
    }),
    (_req, res) => res.status(200).json({ ok: true })
  );

  // 3. Test wallet-based key isolation
  app.get(
    '/wallet',
    createTokenBucketRateLimiter({
      limit: 1,
      windowMs: 60_000,
      keyPrefix: 'test:wallet',
      keyGenerator: extractWalletKey,
      now: () => nowMs,
    }),
    (_req, res) => res.status(200).json({ ok: true })
  );

  // 4. Test graceful degradation when Redis store fails
  const brokenRedisStore: RateLimitStore = {
    async get() {
      throw new Error('ECONNREFUSED redis');
    },
    async set() {
      throw new Error('ECONNREFUSED redis');
    },
  };
  app.get(
    '/fallback',
    createTokenBucketRateLimiter({
      limit: 1,
      windowMs: 60_000,
      keyPrefix: 'test:fallback',
      redisStore: brokenRedisStore,
      now: () => nowMs,
    }),
    (_req, res) => res.status(200).json({ ok: true })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const r1 = await fetch(`${baseUrl}/public`);
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r1.headers.get('ratelimit-limit'), '2');
    assert.strictEqual(r1.headers.get('ratelimit-remaining'), '1');
    assert.ok(Number(r1.headers.get('ratelimit-reset')) >= 0);

    const r2 = await fetch(`${baseUrl}/public`);
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.headers.get('ratelimit-remaining'), '0');

    const r3 = await fetch(`${baseUrl}/public`);
    assert.strictEqual(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);

    // Advance clock by 30s -> refills 1 token (2 tokens / 60s)
    nowMs += 30_000;
    const r4 = await fetch(`${baseUrl}/public`);
    assert.strictEqual(r4.status, 200);

    // Wallet isolation: Wallet A hits limit, Wallet B still allowed
    const wA1 = await fetch(`${baseUrl}/wallet`, {
      headers: { 'x-wallet-address': 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    });
    assert.strictEqual(wA1.status, 200);
    const wA2 = await fetch(`${baseUrl}/wallet`, {
      headers: { 'x-wallet-address': 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    });
    assert.strictEqual(wA2.status, 429);
    const wB1 = await fetch(`${baseUrl}/wallet`, {
      headers: { 'x-wallet-address': 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    });
    assert.strictEqual(wB1.status, 200);

    // Broken Redis gracefully degrades to in-memory fallback
    const f1 = await fetch(`${baseUrl}/fallback`);
    assert.strictEqual(f1.status, 200);
    const f2 = await fetch(`${baseUrl}/fallback`);
    assert.strictEqual(f2.status, 429);

    console.log('✔ All 5/5 token-bucket rate limiter tests passed!');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runRateLimiterTests().catch((err) => {
  console.error('Rate limiter tests failed:', err);
  process.exit(1);
});
