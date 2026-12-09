import assert from 'assert';
import { prisma } from '../config/prisma';
import { FraudService } from '../services/fraud.service';

async function run() {
  const records: any[] = [];
  const origFindFirst = prisma.fraudRecord.findFirst;
  const origCreate = prisma.fraudRecord.create;

  (prisma.fraudRecord as any).findFirst = async ({ where }: any) => {
    const matching = records.filter((r) => r.affiliateAddress === where.affiliateAddress);
    return matching.length > 0 ? matching[matching.length - 1] : null;
  };
  (prisma.fraudRecord as any).create = async ({ data }: any) => {
    const rec = { id: `sim-${records.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
    records.push(rec);
    return rec;
  };

  try {
    const service = new FraudService();
    const baseMs = 1_733_700_000_000;
    let passed = 0;

    // Scenario 1: Human baseline (normal delta, low velocity) -> LOW risk, 0% false positives
    let falsePositives = 0;
    for (let i = 0; i < 20; i++) {
      const clickTs = new Date(baseMs + i * 60_000).toISOString();
      const convTs = new Date(baseMs + i * 60_000 + (30 + i * 3) * 1000).toISOString();
      const res = await service.evaluateRisk({
        campaignId: 'camp-sim-1',
        affiliateAddress: `GHUMAN${i}`,
        clickTimestamp: clickTs,
        conversionTimestamp: convTs,
        ipHash: `human-ip-${i}`,
        velocityPerMinute: 1.5,
        campaignMeanVelocity: 2.0,
        campaignStdDev: 1.0,
        sameIpConcentrationRatio: 0.05,
      });
      if (res.riskLevel !== 'LOW' || res.isAnomaly) falsePositives++;
    }
    assert.strictEqual(falsePositives, 0, 'False positive rate on human baseline must be 0%');
    passed++;

    // Scenario 2: Instant bot (0.4s delta) -> HIGH risk instant anomaly
    const instantRes = await service.evaluateRisk({
      campaignId: 'camp-sim-1',
      affiliateAddress: 'GBOTINSTANT',
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 400).toISOString(),
      ipHash: 'bot-ip-1',
      velocityPerMinute: 2.0,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
    });
    assert.strictEqual(instantRes.riskLevel, 'HIGH');
    assert.strictEqual(instantRes.isAnomaly, true);
    assert.ok(instantRes.reason?.includes('Instant click-to-conversion anomaly'));
    passed++;

    // Scenario 3: Velocity burst (Z-score 4.2 + rapid bot timing) -> CRITICAL risk & auto-pause
    const burstRes = await service.evaluateRisk({
      campaignId: 'camp-sim-1',
      affiliateAddress: 'GBOTBURST',
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 500).toISOString(),
      ipHash: 'burst-ip-1',
      velocityPerMinute: 6.2,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
    });
    assert.strictEqual(burstRes.velocityZScore, 4.2);
    assert.strictEqual(burstRes.riskLevel, 'CRITICAL');
    assert.strictEqual(burstRes.isAnomaly, true);
    assert.strictEqual(burstRes.isPaused, true);
    passed++;

    // Scenario 4: Proxy concentration (90% same IP) -> HIGH risk
    const proxyRes = await service.evaluateRisk({
      campaignId: 'camp-sim-1',
      affiliateAddress: 'GPROXYFARM',
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 45_000).toISOString(),
      ipHash: 'shared-proxy-ip',
      velocityPerMinute: 2.1,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
      sameIpConcentrationRatio: 0.9,
    });
    assert.strictEqual(proxyRes.riskLevel, 'HIGH');
    assert.strictEqual(proxyRes.isAnomaly, true);
    assert.ok(proxyRes.reason?.includes('Proxy IP concentration anomaly'));
    passed++;

    console.log(`✔ fraud.simulation.test.ts: ${passed}/4 synthetic attack scenarios passed (0% baseline FP)`);
  } finally {
    (prisma.fraudRecord as any).findFirst = origFindFirst;
    (prisma.fraudRecord as any).create = origCreate;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
