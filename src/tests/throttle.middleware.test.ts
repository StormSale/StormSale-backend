import assert from 'assert';
import type { Request, Response } from 'express';
import {
  buildSubnetThrottleKey,
  createRedisThrottleStore,
  extractSubnetPrefix,
  hashSubnet,
  InMemoryThrottleStore,
  subnetCooldownThrottle,
} from '../middlewares/throttle.middleware';

function mockReq(ip: string, xff?: string): Request {
  return {
    ip,
    headers: xff ? { 'x-forwarded-for': xff } : {},
    socket: { remoteAddress: ip },
  } as unknown as Request;
}

function mockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res = {
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, getStatus: () => statusCode, getBody: () => body, headers };
}

async function run() {
  let passed = 0;

  // Test 1: /24 subnet normalization & hashing
  assert.strictEqual(extractSubnetPrefix('203.0.113.42'), '203.0.113.0/24');
  assert.strictEqual(extractSubnetPrefix('::ffff:203.0.113.99'), '203.0.113.0/24');
  assert.strictEqual(hashSubnet('203.0.113.10'), hashSubnet('203.0.113.250'));
  assert.notStrictEqual(hashSubnet('203.0.113.10'), hashSubnet('203.0.114.10'));
  assert.ok(buildSubnetThrottleKey('203.0.113.10').startsWith('throttle:subnet:'));
  passed++;

  // Test 2: Rapid burst from same /24 subnet is throttled with 429
  let now = 1_700_000_000_000;
  const store = new InMemoryThrottleStore(() => now);
  const mw = subnetCooldownThrottle({ cooldownSeconds: 10, store });

  let nextCount = 0;
  const r1 = mockRes();
  await mw(mockReq('198.51.100.12'), r1.res, () => { nextCount++; });
  assert.strictEqual(nextCount, 1);

  const r2 = mockRes();
  await mw(mockReq('198.51.100.88'), r2.res, () => { nextCount++; });
  assert.strictEqual(nextCount, 1, 'Second request in same /24 within 10s must be blocked');
  assert.strictEqual(r2.getStatus(), 429);
  assert.strictEqual(r2.headers['Retry-After'], '10');
  passed++;

  // Test 3: Unrelated /24 subnet is unaffected
  const r3 = mockRes();
  await mw(mockReq('198.51.101.12'), r3.res, () => { nextCount++; });
  assert.strictEqual(nextCount, 2, 'Different /24 subnet should not be throttled');
  passed++;

  // Test 4: Key expires automatically after 10s cooldown
  now += 10_001;
  const r4 = mockRes();
  await mw(mockReq('198.51.100.12'), r4.res, () => { nextCount++; });
  assert.strictEqual(nextCount, 3, 'Request after 10s cooldown must succeed');
  passed++;

  // Test 5: Redis adapter issues SET key 1 EX 10 NX with throttle:subnet:<hash>
  const calls: any[] = [];
  const redisStore = createRedisThrottleStore({
    async set(key, value, mode, duration, flag) {
      calls.push({ key, value, mode, duration, flag });
      return calls.length === 1 ? 'OK' : null;
    },
    async ttl() {
      return 7;
    },
  });
  const redisMw = subnetCooldownThrottle({ cooldownSeconds: 10, store: redisStore });
  let redisNext = 0;
  await redisMw(mockReq('10.20.30.1'), mockRes().res, () => { redisNext++; });
  const r5 = mockRes();
  await redisMw(mockReq('10.20.30.254'), r5.res, () => { redisNext++; });
  assert.strictEqual(redisNext, 1);
  assert.strictEqual(r5.getStatus(), 429);
  assert.strictEqual(r5.headers['Retry-After'], '7');
  assert.strictEqual(calls[0].mode, 'EX');
  assert.strictEqual(calls[0].duration, 10);
  assert.strictEqual(calls[0].flag, 'NX');
  assert.ok(calls[0].key.startsWith('throttle:subnet:'));
  passed++;

  console.log(`✔ throttle.middleware.test.ts: ${passed}/5 tests passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
