import assert from 'assert';
import { InMemorySortedSetStore, VelocityTrackerService } from '../services/redis.service';
import { FraudService } from '../services/fraud.service';

async function run() {
  const store = new InMemorySortedSetStore(50);
  const tracker = new VelocityTrackerService(store, 60);
  const affiliate = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const campaignId = 'camp-vel-74';

  const t0 = 1_700_000_000_000;
  assert.strictEqual(tracker.buildKey(affiliate, campaignId), `velocity:${affiliate.toLowerCase()}:${campaignId}`);

  for (let i = 0; i < 5; i++) {
    const count = await tracker.recordAndGetVelocity(affiliate, campaignId, t0 + i * 2000, `ev-${i}`);
    assert.strictEqual(count, i + 1);
  }

  const afterWindow = await tracker.recordAndGetVelocity(affiliate, campaignId, t0 + 69_000, 'ev-new');
  assert.strictEqual(afterWindow, 1, 'Expired entries outside 60s window must be pruned');

  const fraudService = new FraudService(tracker);
  for (let i = 0; i < 5; i++) {
    await tracker.recordAndGetVelocity(affiliate, campaignId, t0 + 70_000 + i * 1000, `burst-${i}`);
  }
  const record = await fraudService.evaluateRisk({
    campaignId,
    affiliateAddress: affiliate,
    clickTimestamp: new Date(t0 + 69_000).toISOString(),
    conversionTimestamp: new Date(t0 + 76_000).toISOString(),
    ipHash: 'hash-1',
    campaignMeanVelocity: 2.0,
    campaignStdDev: 1.0,
  });
  assert.strictEqual(record.isAnomaly, true);
  assert.strictEqual(record.riskLevel, 'HIGH');

  console.log('PASS: fraud-velocity-tracker.test.ts (rolling 60s window + FraudService integration)');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
