import assert from 'assert';
import express from 'express';
import http from 'http';
import {
  createRateLimiter,
  extractWalletKey,
  RATE_LIMIT_PRESETS,
  type RedisLikeClient,
} from '../middlewares/rateLimiter.middleware';

async function runTests() {
  console.log('Running Token Bucket Rate Limiter tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('exposes standard preset capacities (100/300/500 per minute)', async () => {
    assert.strictEqual(RATE_LIMIT_PRESETS.publicIp.capacity, 100);
    assert.strictEqual(RATE_LIMIT_PRESETS.shortLinkRedirect.capacity, 300);
    assert.strictEqual(RATE_LIMIT_PRESETS.authenticatedWallet.capacity, 500);
  });

  await test('sets RateLimit-* headers and returns 429 + Retry-After when bucket is exhausted', async () => {
    let fakeNow = 1_700_000_000_000;
    const app = express();
    app.use(
      createRateLimiter({
        capacity: 2,
        windowMs: 60_000,
        keyPrefix: 'test-ip',
        now: () => fakeNow,
      }),
    );
    app.get('/ping', (_req, res) => res.status(200).json({ ok: true }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/ping`;

    try {
      const r1 = await fetch(url);
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r1.headers.get('ratelimit-limit'), '2');
      assert.strictEqual(r1.headers.get('ratelimit-remaining'), '1');
      assert.ok(Number(r1.headers.get('ratelimit-reset')) >= 1);

      const r2 = await fetch(url);
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r2.headers.get('ratelimit-remaining'), '0');

      const r3 = await fetch(url);
      assert.strictEqual(r3.status, 429);
      assert.strictEqual(r3.headers.get('ratelimit-remaining'), '0');
      assert.ok(Number(r3.headers.get('retry-after')) >= 1);

      // Advance time by 35 seconds (> 30s needed for 1 token refill at 2/60s)
      fakeNow += 35_000;
      const r4 = await fetch(url);
      assert.strictEqual(r4.status, 200);
    } finally {
      server.close();
    }
  });

  await test('isolates buckets per authenticated wallet header', async () => {
    const app = express();
    app.use(
      createRateLimiter({
        capacity: 1,
        windowMs: 60_000,
        keyPrefix: 'test-wallet',
        keyGenerator: extractWalletKey,
      }),
    );
    app.get('/wallet', (_req, res) => res.status(200).json({ ok: true }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/wallet`;

    try {
      const w1First = await fetch(url, { headers: { 'x-wallet-address': 'GAAA1' } });
      assert.strictEqual(w1First.status, 200);

      const w1Second = await fetch(url, { headers: { 'x-wallet-address': 'GAAA1' } });
      assert.strictEqual(w1Second.status, 429);

      const w2First = await fetch(url, { headers: { 'x-wallet-address': 'GBBB2' } });
      assert.strictEqual(w2First.status, 200);
    } finally {
      server.close();
    }
  });

  await test('uses Redis backend when available and degrades gracefully to in-memory on Redis failure', async () => {
    const kv = new Map<string, string>();
    let failRedis = false;

    const mockRedis: RedisLikeClient = {
      async get(key: string) {
        if (failRedis) throw new Error('ECONNREFUSED');
        return kv.get(key) ?? null;
      },
      async set(key: string, value: string) {
        if (failRedis) throw new Error('ECONNREFUSED');
        kv.set(key, value);
        return 'OK';
      },
    };

    const app = express();
    app.use(
      createRateLimiter({
        capacity: 2,
        windowMs: 60_000,
        keyPrefix: 'test-redis',
        redisClient: mockRedis,
      }),
    );
    app.get('/data', (_req, res) => res.status(200).json({ ok: true }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/data`;

    try {
      const r1 = await fetch(url);
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(kv.size, 1);

      // Simulate Redis outage
      failRedis = true;
      const r2 = await fetch(url);
      assert.strictEqual(r2.status, 200);
      const r3 = await fetch(url);
      assert.strictEqual(r3.status, 200);
      const r4 = await fetch(url);
      assert.strictEqual(r4.status, 429);
    } finally {
      server.close();
    }
  });

  console.log(`✔ All ${passed}/${passed} Token Bucket Rate Limiter tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
