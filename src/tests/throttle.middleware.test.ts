import assert from 'assert';
import express from 'express';
import http from 'http';
import {
  createSubnetThrottleMiddleware,
  extractSubnetPrefix,
  hashSubnetKey,
  type ThrottleRedisClient,
} from '../middlewares/throttle.middleware';

async function runTests() {
  console.log('Running Subnet Cooldown Throttle Middleware tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('hashes /24 IPv4 subnets deterministically to throttle:subnet:<hash>', async () => {
    assert.strictEqual(extractSubnetPrefix('203.0.113.14'), '203.0.113.0/24');
    assert.strictEqual(extractSubnetPrefix('::ffff:203.0.113.99'), '203.0.113.0/24');
    const k1 = hashSubnetKey('203.0.113.14');
    const k2 = hashSubnetKey('203.0.113.99');
    const k3 = hashSubnetKey('198.51.100.14');
    assert.ok(k1.startsWith('throttle:subnet:'));
    assert.strictEqual(k1, k2);
    assert.notStrictEqual(k1, k3);
  });

  await test('throttles rapid bursts from the same /24 subnet while leaving unrelated subnets unaffected', async () => {
    let fakeNow = 1_700_000_000_000;
    const app = express();
    app.post(
      '/convert',
      createSubnetThrottleMiddleware({ cooldownMs: 10_000, now: () => fakeNow }),
      (_req, res) => res.status(200).json({ ok: true }),
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/convert`;

    try {
      const r1 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.10' } });
      assert.strictEqual(r1.status, 200);

      // Different host in same /24 subnet within 10s -> 429
      const r2 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.250' } });
      assert.strictEqual(r2.status, 429);
      assert.strictEqual(r2.headers.get('retry-after'), '10');

      // Different /24 subnet -> unaffected (200)
      const r3 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.10' } });
      assert.strictEqual(r3.status, 200);

      // After 10s cooldown expires -> allowed again
      fakeNow += 10_001;
      const r4 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.10' } });
      assert.strictEqual(r4.status, 200);
    } finally {
      server.close();
    }
  });

  await test('persists cooldown with PX TTL in Redis and falls back to memory on Redis error', async () => {
    let fakeNow = 1_700_000_000_000;
    const store = new Map<string, { value: string; expiresAt: number }>();
    let failRedis = false;

    const mockRedis: ThrottleRedisClient = {
      async get(key: string) {
        if (failRedis) throw new Error('ECONNREFUSED');
        const entry = store.get(key);
        if (!entry || entry.expiresAt <= fakeNow) {
          store.delete(key);
          return null;
        }
        return entry.value;
      },
      async set(key: string, value: string, options?: { PX?: number }) {
        if (failRedis) throw new Error('ECONNREFUSED');
        store.set(key, { value, expiresAt: fakeNow + (options?.PX ?? 10_000) });
        return 'OK';
      },
      async pTTL(key: string) {
        const entry = store.get(key);
        return entry ? Math.max(0, entry.expiresAt - fakeNow) : -2;
      },
    };

    const app = express();
    app.post(
      '/convert',
      createSubnetThrottleMiddleware({
        cooldownMs: 10_000,
        redisClient: mockRedis,
        now: () => fakeNow,
      }),
      (_req, res) => res.status(200).json({ ok: true }),
    );

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/convert`;

    try {
      const r1 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.5' } });
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(store.size, 1);

      const r2 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.88' } });
      assert.strictEqual(r2.status, 429);

      // Expire Redis key
      fakeNow += 10_001;
      const r3 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.5' } });
      assert.strictEqual(r3.status, 200);

      // Simulate Redis outage -> graceful memory fallback
      failRedis = true;
      const r4 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.5' } });
      assert.strictEqual(r4.status, 200);
      const r5 = await fetch(url, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.6' } });
      assert.strictEqual(r5.status, 429);
    } finally {
      server.close();
    }
  });

  console.log(`✔ All ${passed}/${passed} Subnet Cooldown Throttle Middleware tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
