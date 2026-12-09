import assert from "assert";
import {
  FraudService,
  detectInstantConversion,
  INSTANT_CONVERSION_REASON,
} from "../services/fraud.service";

async function runTests() {
  const service = new FraudService();
  const baseTime = new Date("2026-12-09T10:00:00.000Z").getTime();

  // 1. Sub-2-second conversion flagged as HIGH risk instant anomaly
  const botRes = await service.evaluateRisk({
    campaignId: "cmp-fraud-76",
    affiliateAddress: "GFRAUDBOT1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    clickTimestamp: new Date(baseTime).toISOString(),
    conversionTimestamp: new Date(baseTime + 850).toISOString(), // 0.85s
    ipHash: "hash-bot-1",
    velocityPerMinute: 1.5,
    campaignMeanVelocity: 2.0,
    campaignStdDev: 1.0,
  });
  assert.strictEqual(botRes.isInstantAnomaly, true);
  assert.strictEqual(botRes.isAnomaly, true);
  assert.strictEqual(botRes.riskLevel, "HIGH");
  assert.strictEqual(botRes.reason, INSTANT_CONVERSION_REASON);
  assert.ok(botRes.timeDeltaSeconds < 2.0);

  // 2. Realistic human delta (30s) passes with LOW risk
  const human30s = await service.evaluateRisk({
    campaignId: "cmp-fraud-76",
    affiliateAddress: "GFRAUDHUM1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    clickTimestamp: new Date(baseTime).toISOString(),
    conversionTimestamp: new Date(baseTime + 30_000).toISOString(),
    ipHash: "hash-human-1",
  });
  assert.strictEqual(human30s.isInstantAnomaly, false);
  assert.strictEqual(human30s.isAnomaly, false);
  assert.strictEqual(human30s.riskLevel, "LOW");

  // 3. Realistic human delta (2m) passes with LOW risk
  const human2m = await service.evaluateRisk({
    campaignId: "cmp-fraud-76",
    affiliateAddress: "GFRAUDHUM2AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    clickTimestamp: new Date(baseTime).toISOString(),
    conversionTimestamp: new Date(baseTime + 120_000).toISOString(),
    ipHash: "hash-human-2",
  });
  assert.strictEqual(human2m.isInstantAnomaly, false);
  assert.strictEqual(human2m.riskLevel, "LOW");

  // 4. Boundary check at exact 2.0s and 1.999s
  assert.strictEqual(
    detectInstantConversion(new Date(baseTime).toISOString(), new Date(baseTime + 1999).toISOString()).isInstantAnomaly,
    true
  );
  assert.strictEqual(
    detectInstantConversion(new Date(baseTime).toISOString(), new Date(baseTime + 2000).toISOString()).isInstantAnomaly,
    false
  );

  console.log("✔ Instant conversion detector tests passed (12 assertions)");
}

runTests().catch((err) => { console.error(err); process.exit(1); });
