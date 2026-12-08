process.env.NODE_ENV = 'test';

import assert from 'assert';
import { FraudService } from '../services/fraud.service';
import { prisma } from '../config/prisma';

const AFF_BOT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const AFF_ORGANIC = 'GCLXJ7D53VN4CWWY4Q3J7JFLBZZWEMDGYZZ677X64M35G4WWTEST2222';

async function run() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  await test('flags REPETITIVE_SUB_ID_BURST when >90% conversions share one subId across >20 distinct IPs in <1h', async () => {
    const svc = new FraudService();
    const baseTime = Date.now();
    let lastResult = null;

    for (let i = 1; i <= 21; i++) {
      lastResult = await svc.evaluateRepetitiveSubId({
        campaignId: 'cmp-subid-1',
        affiliateAddress: AFF_BOT,
        ipHash: `iphash-proxy-${i}`,
        subId: 'bot-farm-auto-01',
        timestampMs: baseTime + i * 1000,
      });
    }

    assert.ok(lastResult);
    assert.strictEqual(lastResult.flagged, true);
    assert.strictEqual(lastResult.flagCode, 'REPETITIVE_SUB_ID_BURST');
    assert.strictEqual(lastResult.riskFactorCode, 'REPETITIVE_SUB_ID');
    assert.strictEqual(lastResult.distinctIpCount, 21);
    assert.strictEqual(lastResult.dominantShare, 1);
    assert.ok(lastResult.auditRecordId);

    const records = await prisma.fraudRecord.findMany({ where: { affiliateAddress: AFF_BOT.toLowerCase() } });
    assert.ok(records.some((r) => r.reason?.includes('REPETITIVE_SUB_ID')));
  });

  await test('does not flag organic affiliates with diverse subIds across >20 IPs', async () => {
    const svc = new FraudService();
    const baseTime = Date.now();
    let lastResult = null;

    for (let i = 1; i <= 25; i++) {
      lastResult = await svc.evaluateRepetitiveSubId({
        campaignId: 'cmp-subid-2',
        affiliateAddress: AFF_ORGANIC,
        ipHash: `iphash-organic-${i}`,
        subId: `channel-${i % 5}`,
        timestampMs: baseTime + i * 1000,
      });
    }

    assert.ok(lastResult);
    assert.strictEqual(lastResult.flagged, false);
    assert.strictEqual(lastResult.flagCode, null);
    assert.strictEqual(lastResult.riskFactorCode, null);
    assert.strictEqual(lastResult.auditRecordId, null);
  });

  await test('evicts observations older than 1 hour from sliding window', async () => {
    const svc = new FraudService();
    const oldTime = Date.now() - 2 * 60 * 60 * 1000;
    const now = Date.now();

    for (let i = 1; i <= 20; i++) {
      await svc.evaluateRepetitiveSubId({
        campaignId: 'cmp-subid-3',
        affiliateAddress: 'GDZ3A7OQG6FHKH6R3O2XZS5G442XMQ34F35Z4U5Q73A4H6Z3J2B5TEST',
        ipHash: `old-ip-${i}`,
        subId: 'same-subid',
        timestampMs: oldTime + i * 1000,
      });
    }

    const res = await svc.evaluateRepetitiveSubId({
      campaignId: 'cmp-subid-3',
      affiliateAddress: 'GDZ3A7OQG6FHKH6R3O2XZS5G442XMQ34F35Z4U5Q73A4H6Z3J2B5TEST',
      ipHash: 'fresh-ip-1',
      subId: 'same-subid',
      timestampMs: now,
    });

    assert.strictEqual(res.flagged, false);
    assert.strictEqual(res.distinctIpCount, 1);
  });

  console.log(`\n✅ Repetitive subId tests passed: ${passed}/${passed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
