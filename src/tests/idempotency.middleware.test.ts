import assert from 'node:assert/strict';
import { Request, Response } from 'express';
import {
  DEFAULT_IDEMPOTENCY_TTL_SECONDS,
  IDEMPOTENT_REPLAY_HEADER,
  InMemoryIdempotencyStore,
  idempotencyMiddleware
} from '../middlewares/idempotency.middleware';
import { ConversionController } from '../controllers/conversion.controller';

function createMockRes() {
  const headers: Record<string, string> = {};
  return {
    statusCode: 200,
    body: null as unknown,
    headers,
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    }
  };
}

function createMockReq(body: Record<string, unknown>, key?: string): Request {
  return {
    body,
    header(name: string) {
      return name.toLowerCase() === 'idempotency-key' ? key : undefined;
    }
  } as unknown as Request;
}

async function runTests() {
  let passed = 0;
  let nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
  const store = new InMemoryIdempotencyStore(() => nowMs);
  const mw = idempotencyMiddleware({ store, ttlSeconds: DEFAULT_IDEMPOTENCY_TTL_SECONDS });

  let executions = 0;
  const ctrl = new ConversionController(() => {
    executions += 1;
  });

  const payload = {
    externalRefId: 'crm-order-9001',
    campaignId: 'camp-1',
    affiliateWallet: 'G' + 'A'.repeat(55),
    saleAmount: 250,
    currency: 'USDC'
  };

  // 1. First request executes controller and caches response
  const res1 = createMockRes();
  await mw(createMockReq(payload, 'idem-9001'), res1 as unknown as Response, () => {
    void ctrl.ingestConversion(createMockReq(payload, 'idem-9001'), res1 as unknown as Response);
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(res1.statusCode, 201);
  assert.equal(executions, 1);
  assert.equal(res1.headers[IDEMPOTENT_REPLAY_HEADER], undefined);
  passed += 1;

  // 2. Duplicate request within 24h returns identical status/body with Idempotent-Replay: true and no double execution
  const res2 = createMockRes();
  let secondNextCalled = false;
  await mw(createMockReq(payload, 'idem-9001'), res2 as unknown as Response, () => {
    secondNextCalled = true;
  });
  assert.equal(secondNextCalled, false);
  assert.equal(executions, 1);
  assert.equal(res2.statusCode, 201);
  assert.equal(res2.headers[IDEMPOTENT_REPLAY_HEADER], 'true');
  assert.deepEqual(res2.body, res1.body);
  passed += 1;

  // 3. Same key with different payload returns 409 Conflict
  const res3 = createMockRes();
  await mw(
    createMockReq({ ...payload, saleAmount: 999 }, 'idem-9001'),
    res3 as unknown as Response,
    () => {}
  );
  assert.equal(res3.statusCode, 409);
  passed += 1;

  // 4. After 24h TTL expiry, key is evicted and request executes fresh
  nowMs += DEFAULT_IDEMPOTENCY_TTL_SECONDS * 1000 + 1;
  const res4 = createMockRes();
  let fourthNextCalled = false;
  await mw(createMockReq(payload, 'idem-9001'), res4 as unknown as Response, () => {
    fourthNextCalled = true;
    void ctrl.ingestConversion(createMockReq(payload, 'idem-9001'), res4 as unknown as Response);
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fourthNextCalled, true);
  assert.equal(executions, 2);
  passed += 1;

  // 5. requireHeader mode rejects missing Idempotency-Key with 400
  const strictMw = idempotencyMiddleware({ store, requireHeader: true });
  const res5 = createMockRes();
  await strictMw(createMockReq(payload), res5 as unknown as Response, () => {});
  assert.equal(res5.statusCode, 400);
  passed += 1;

  console.log(`ALL ${passed} TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
