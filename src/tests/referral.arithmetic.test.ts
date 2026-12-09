import assert from "assert";
import { ReferralService } from "../services/referral.service";

const STROOPS_PER_XLM = 10_000_000;

/**
 * Deterministic PRNG (Mulberry32) so property-based tests are reproducible
 * while covering 1,000 varied combinations of amounts and split rates.
 */
function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runPropertyBasedTests() {
  const service = new ReferralService();
  const seller = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const recruiter = "GCK4LPO7V9K8M1N0P4Q3R2S1T0U9V8W7X6Y5Z4A3B2C1D0E9F8A7B6AA";

  const start = performance.now();
  const rng = createRng(20261209);
  const ITERATIONS = 1000;

  // 1. 1,000 randomized property-based iterations
  for (let i = 0; i < ITERATIONS; i++) {
    // Vary sale amounts from 1 to 10,000,000 XLM (including fractional stroop-level values)
    const saleAmountXlm = Number((1 + rng() * 9_999_999).toFixed(7));
    // Vary total commission rate from 0.1% to 50%
    const totalCommissionRatePercent = Number((0.1 + rng() * 49.9).toFixed(4));
    // Vary override rate from 0% to totalCommissionRatePercent
    const overrideRatePercent = Number((rng() * totalCommissionRatePercent).toFixed(4));
    const withRecruiter = i % 10 !== 0; // 90% two-tier, 10% single-tier

    const result = service.calculateCommissionSplit({
      saleAmountXlm,
      totalCommissionRatePercent,
      sellingAffiliateAddress: seller,
      recruiterAddress: withRecruiter ? recruiter : undefined,
      overrideRatePercent,
    });

    const totalStroops = BigInt(Math.round(result.totalCommissionXlm * STROOPS_PER_XLM));
    const directStroops = BigInt(result.sellingAffiliateStroops);
    const overrideStroops = BigInt(result.recruiterOverrideStroops);

    assert.strictEqual(
      directStroops + overrideStroops,
      totalStroops,
      `Iteration ${i}: Stroop leakage detected (${directStroops} + ${overrideStroops} !== ${totalStroops}) for sale=${saleAmountXlm}, rate=${totalCommissionRatePercent}, override=${overrideRatePercent}`
    );
    assert.ok(directStroops >= BigInt(0), `Iteration ${i}: directStroops must be non-negative`);
    assert.ok(overrideStroops >= BigInt(0), `Iteration ${i}: overrideStroops must be non-negative`);
    if (!withRecruiter) {
      assert.strictEqual(overrideStroops, BigInt(0), `Iteration ${i}: no recruiter must yield 0 override`);
    }
  }

  // 2. Explicit edge cases: zero, tiny, huge, prime decimal rates
  const edgeCases = [
    { saleAmountXlm: 0, totalCommissionRatePercent: 10, overrideRatePercent: 2 },
    { saleAmountXlm: 0.0000001, totalCommissionRatePercent: 10, overrideRatePercent: 3 },
    { saleAmountXlm: 1, totalCommissionRatePercent: 7.13, overrideRatePercent: 1.97 },
    { saleAmountXlm: 10_000_000, totalCommissionRatePercent: 13.37, overrideRatePercent: 3.1415 },
    { saleAmountXlm: 9_999_999.9999999, totalCommissionRatePercent: 29.99, overrideRatePercent: 29.99 },
    { saleAmountXlm: 12345.6789012, totalCommissionRatePercent: 10, overrideRatePercent: 0 },
  ];

  for (const tc of edgeCases) {
    const res = service.calculateCommissionSplit({
      ...tc,
      sellingAffiliateAddress: seller,
      recruiterAddress: recruiter,
    });
    const totalStroops = BigInt(Math.round(res.totalCommissionXlm * STROOPS_PER_XLM));
    const directStroops = BigInt(res.sellingAffiliateStroops);
    const overrideStroops = BigInt(res.recruiterOverrideStroops);
    assert.strictEqual(
      directStroops + overrideStroops,
      totalStroops,
      `Edge case failed for ${JSON.stringify(tc)}: ${directStroops} + ${overrideStroops} !== ${totalStroops}`
    );
  }

  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 500, `Expected < 500ms execution, got ${elapsedMs.toFixed(2)}ms`);

  console.log(
    `✔ Property-based commission split tests passed: ${ITERATIONS} random iterations + ${edgeCases.length} edge cases in ${elapsedMs.toFixed(2)}ms`
  );
}

runPropertyBasedTests();
