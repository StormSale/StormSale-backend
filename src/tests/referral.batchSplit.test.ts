import assert from 'assert';
import { performance } from 'perf_hooks';
import { Request, Response } from 'express';
import {
  ReferralService,
  xlmToStroops,
  stroopsToXlmString,
  CalculateCommissionSplitInput
} from '../services/referral.service';
import { ReferralController } from '../controllers/referral.controller';

const SELLER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const RECRUITER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB222';

function createMockRes() {
  let statusCode = 0;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

async function runTests() {
  console.log('Running batch Stroop commission split calculator tests (#44)...');
  const service = new ReferralService();
  const controller = new ReferralController();

  // 1. Exact Stroop conversion for smallest fractional XLM unit (1 Stroop = 0.0000001 XLM)
  assert.strictEqual(xlmToStroops(0.0000001), BigInt(1), '0.0000001 XLM must equal 1 Stroop');
  assert.strictEqual(xlmToStroops('0.0000001'), BigInt(1), 'String 0.0000001 XLM must equal 1 Stroop');
  assert.strictEqual(xlmToStroops(1), BigInt(10000000), '1 XLM must equal 10,000,000 Stroops');
  assert.strictEqual(stroopsToXlmString(BigInt(1)), '0.0000001', '1 Stroop must format to 0.0000001');

  // 2. Zero rounding drift on fractional amounts where float math drifts (e.g. 0.0000001, 0.3333333, 19.99)
  const fractionalCases: CalculateCommissionSplitInput[] = [
    { saleAmountXlm: 0.0000001, totalCommissionRatePercent: 100, sellingAffiliateAddress: SELLER, recruiterAddress: RECRUITER, overrideRatePercent: 20 },
    { saleAmountXlm: 0.3333333, totalCommissionRatePercent: 15.5, sellingAffiliateAddress: SELLER, recruiterAddress: RECRUITER, overrideRatePercent: 3.33 },
    { saleAmountXlm: 19.99, totalCommissionRatePercent: 12.75, sellingAffiliateAddress: SELLER, recruiterAddress: RECRUITER, overrideRatePercent: 2.25 },
    { saleAmountXlm: 100000.1234567, totalCommissionRatePercent: 10, sellingAffiliateAddress: SELLER, recruiterAddress: RECRUITER, overrideRatePercent: 2.5 },
    { saleAmountXlm: 7.7777777, totalCommissionRatePercent: 10, sellingAffiliateAddress: SELLER }
  ];

  const batch = service.calculateBatchCommissionSplit(fractionalCases);
  assert.strictEqual(batch.count, fractionalCases.length);

  for (const r of batch.results) {
    const direct = BigInt(r.sellingAffiliateStroops);
    const override = BigInt(r.recruiterOverrideStroops);
    const total = BigInt(r.totalCommissionStroops);
    assert.strictEqual(direct + override, total, `Zero rounding drift violated for ${r.saleAmountXlm}`);
  }
  assert.strictEqual(
    BigInt(batch.totalDirectStroops) + BigInt(batch.totalOverrideStroops),
    BigInt(batch.totalCommissionStroops),
    'Batch totals must satisfy totalDirectStroops + totalOverrideStroops === totalCommissionStroops'
  );

  // 3. Fractional 1 Stroop at 100% commission with recruiter: direct gets 1, override gets 0, sum === 1
  const tiny = batch.results[0];
  assert.strictEqual(tiny.totalCommissionStroops, '1');
  assert.strictEqual(BigInt(tiny.sellingAffiliateStroops) + BigInt(tiny.recruiterOverrideStroops), BigInt(1));

  // 4. Performance benchmark: 1000 items under 20ms (after JIT warm-up)
  const items1000: CalculateCommissionSplitInput[] = Array.from({ length: 1000 }, (_, i) => ({
    saleAmountXlm: Number((10 + (i % 97) * 0.1234567).toFixed(7)),
    totalCommissionRatePercent: 10,
    sellingAffiliateAddress: SELLER,
    recruiterAddress: RECRUITER,
    overrideRatePercent: 2.5
  }));
  // Warm up V8 JIT
  service.calculateBatchCommissionSplit(items1000);
  service.calculateBatchCommissionSplit(items1000);

  let bestMs = Infinity;
  let perfResult = service.calculateBatchCommissionSplit(items1000);
  for (let run = 0; run < 3; run++) {
    const t0 = performance.now();
    perfResult = service.calculateBatchCommissionSplit(items1000);
    const elapsed = performance.now() - t0;
    if (elapsed < bestMs) bestMs = elapsed;
  }
  console.log(`1000-item batch split completed in ${bestMs.toFixed(2)}ms (best of 3)`);
  assert.strictEqual(perfResult.count, 1000);
  assert.strictEqual(
    BigInt(perfResult.totalDirectStroops) + BigInt(perfResult.totalOverrideStroops),
    BigInt(perfResult.totalCommissionStroops),
    '1000-item aggregate must have zero rounding drift'
  );
  assert.ok(bestMs < 20, `Expected 1000 items in <20ms, took ${bestMs.toFixed(2)}ms`);

  // 5. Controller endpoint validation: 200 on valid payload, 400 on empty items
  {
    const req = { body: { items: fractionalCases.slice(0, 2) } } as Request;
    const mock = createMockRes();
    await controller.calculateBatchCommissionSplit(req, mock.res);
    assert.strictEqual(mock.getStatus(), 200);
    const payload = mock.getBody() as { count: number };
    assert.strictEqual(payload.count, 2);
  }
  {
    const req = { body: { items: [] } } as Request;
    const mock = createMockRes();
    await controller.calculateBatchCommissionSplit(req, mock.res);
    assert.strictEqual(mock.getStatus(), 400);
  }

  console.log('ALL BATCH STROOP COMMISSION SPLIT TESTS PASSED (5/5)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
