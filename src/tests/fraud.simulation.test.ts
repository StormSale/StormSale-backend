import assert from 'assert';
import { FraudService } from '../services/fraud.service';

async function runTests() {
  console.log('Running Synthetic Fraud Attack Simulation Test Suite...');
  const fraudService = new FraudService();
  const baseMs = Date.parse('2026-12-08T18:00:00.000Z');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('Scenario 1: Human baseline (normal delta, low velocity, diverse IPs) -> LOW risk with 0% false positives', async () => {
    let falsePositives = 0;
    const sampleSize = 20;

    for (let i = 0; i < sampleSize; i += 1) {
      const clickAt = new Date(baseMs + i * 60_000).toISOString();
      const convAt = new Date(baseMs + i * 60_000 + (45 + i * 3) * 1000).toISOString();
      const rec = await fraudService.evaluateRisk({
        campaignId: 'cmp-sim-human',
        affiliateAddress: `GAHUMAN00000000000000000000000000000000000000000000000${String(i).padStart(2, '0')}`,
        clickTimestamp: clickAt,
        conversionTimestamp: convAt,
        ipHash: `hash-human-${i}`,
        velocityPerMinute: 1.5,
        campaignMeanVelocity: 2.0,
        campaignStdDev: 1.0,
        ipConcentrationRatio: 0.1,
      });

      if (rec.riskLevel !== 'LOW' || rec.isAnomaly) {
        falsePositives += 1;
      }
    }

    assert.strictEqual(falsePositives, 0, 'False positive rate on human baseline must be 0%');
  });

  await test('Scenario 2: Instant bot (0.4s click-to-conversion delta) -> HIGH risk instant anomaly', async () => {
    const rec = await fraudService.evaluateRisk({
      campaignId: 'cmp-sim-bot',
      affiliateAddress: 'GABOTINSTANT00000000000000000000000000000000000000000001',
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 400).toISOString(),
      ipHash: 'hash-bot-instant',
      velocityPerMinute: 1.8,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
    });

    assert.strictEqual(rec.riskLevel, 'HIGH');
    assert.strictEqual(rec.isAnomaly, true);
    assert.ok((rec.reason || '').includes('Instant click-to-conversion anomaly'));
  });

  await test('Scenario 3: Velocity burst (Z-score 4.2) -> CRITICAL risk and auto-pause', async () => {
    const rec = await fraudService.evaluateRisk({
      campaignId: 'cmp-sim-burst',
      affiliateAddress: 'GABOTBURST0000000000000000000000000000000000000000000002',
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 15_000).toISOString(),
      ipHash: 'hash-bot-burst',
      velocityPerMinute: 6.2,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
    });

    assert.strictEqual(rec.velocityZScore, 4.2);
    assert.strictEqual(rec.riskLevel, 'CRITICAL');
    assert.strictEqual(rec.isAnomaly, true);
    assert.strictEqual(rec.isPaused, true);
  });

  await test('Scenario 4: Proxy concentration (90% same IP) -> HIGH risk', async () => {
    const syntheticIps = [
      ...Array(9).fill('proxy-ip-hash-same'),
      'proxy-ip-hash-other',
    ];
    const counts = new Map<string, number>();
    for (const h of syntheticIps) {
      counts.set(h, (counts.get(h) ?? 0) + 1);
    }
    const maxShare = Math.max(...counts.values()) / syntheticIps.length;
    assert.strictEqual(maxShare, 0.9);

    const rec = await fraudService.evaluateRisk({
      campaignId: 'cmp-sim-proxy',
      affiliateAddress: 'GABOTPROXY0000000000000000000000000000000000000000000003',
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 30_000).toISOString(),
      ipHash: 'proxy-ip-hash-same',
      velocityPerMinute: 2.0,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
      ipConcentrationRatio: maxShare,
    });

    assert.strictEqual(rec.riskLevel, 'HIGH');
    assert.strictEqual(rec.isAnomaly, true);
    assert.ok((rec.reason || '').includes('Proxy IP concentration anomaly'));
  });

  console.log(`✔ All ${passed}/${passed} Synthetic Fraud Attack Simulation scenarios passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
