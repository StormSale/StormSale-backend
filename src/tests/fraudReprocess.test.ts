process.env.NODE_ENV = 'test';

import assert from 'assert';
import { prisma } from '../config/prisma';
import { FraudService } from '../services/fraud.service';
import { parseReprocessArgs, runFraudReprocessJob } from '../workers/fraudReprocess.worker';

async function run() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  await test('parseReprocessArgs parses --days, --batch-size, --throttle-ms, and --dry-run', () => {
    const parsed = parseReprocessArgs(['--days=14', '--batch-size=25', '--throttle-ms=0', '--dry-run']);
    assert.strictEqual(parsed.days, 14);
    assert.strictEqual(parsed.batchSize, 25);
    assert.strictEqual(parsed.throttleMs, 0);
    assert.strictEqual(parsed.dryRun, true);
  });

  await test('reprocesses historical records without duplicating database rows and reports newly flagged affiliates', async () => {
    const affFlag = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const affClean = 'GCLXJ7D53VN4CWWY4Q3J7JFLBZZWEMDGYZZ677X64M35G4WWTEST2222';

    await prisma.fraudRecord.create({
      data: {
        campaignId: 'cmp-rep-1',
        affiliateAddress: affFlag,
        riskLevel: 'MEDIUM',
        velocityZScore: 2.75,
        isAnomaly: false,
        isPaused: false,
        reason: 'Borderline velocity under old threshold',
      },
    });

    await prisma.fraudRecord.create({
      data: {
        campaignId: 'cmp-rep-1',
        affiliateAddress: affClean,
        riskLevel: 'LOW',
        velocityZScore: 0.8,
        isAnomaly: false,
        isPaused: false,
        reason: 'Normal telemetry bounds',
      },
    });

    const beforeCount = (await prisma.fraudRecord.findMany()).length;
    const report = await runFraudReprocessJob(['--days=7', '--batch-size=1', '--throttle-ms=0']);
    const afterCount = (await prisma.fraudRecord.findMany()).length;

    assert.strictEqual(afterCount, beforeCount, 'Reprocessing must not duplicate FraudRecord rows');
    assert.strictEqual(report.days, 7);
    assert.strictEqual(report.scannedRecords, 2);
    assert.strictEqual(report.updatedRecords, 1);
    assert.deepStrictEqual(report.newlyFlaggedAffiliates, [affFlag.toLowerCase()]);
    assert.strictEqual(report.riskUpgrades.length, 1);
    assert.strictEqual(report.riskUpgrades[0].previousRisk, 'MEDIUM');
    assert.strictEqual(report.riskUpgrades[0].newRisk, 'HIGH');

    const svc = new FraudService();
    const profile = await svc.getAffiliateRiskProfile(affFlag);
    assert.strictEqual(profile.currentRiskLevel, 'HIGH');
    assert.strictEqual(profile.anomaliesDetected, 1);
  });

  console.log(`\n✅ Fraud reprocess worker tests passed: ${passed}/${passed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
