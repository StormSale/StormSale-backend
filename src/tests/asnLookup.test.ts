process.env.NODE_ENV = 'test';

import assert from 'assert';
import { lookupDatacenterAsn } from '../utils/asnLookup';
import { FraudService } from '../services/fraud.service';

async function run() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  await test('flags known datacenter ranges (AWS, DigitalOcean, Hetzner, OVH) accurately', () => {
    const aws = lookupDatacenterAsn('52.14.22.10');
    assert.strictEqual(aws.isDatacenterProxy, true);
    assert.strictEqual(aws.provider, 'AWS');
    assert.strictEqual(aws.asn, 'AS16509');

    const docean = lookupDatacenterAsn('159.65.12.34');
    assert.strictEqual(docean.isDatacenterProxy, true);
    assert.strictEqual(docean.provider, 'DigitalOcean');

    const hetzner = lookupDatacenterAsn('95.216.100.5');
    assert.strictEqual(hetzner.isDatacenterProxy, true);
    assert.strictEqual(hetzner.provider, 'Hetzner');

    const ovh = lookupDatacenterAsn('51.38.45.99');
    assert.strictEqual(ovh.isDatacenterProxy, true);
    assert.strictEqual(ovh.provider, 'OVH');
  });

  await test('identifies residential ISP connections (Comcast, Verizon, Vodafone) as clean', () => {
    for (const residentialIp of ['73.162.45.12', '71.190.12.8', '82.132.215.44']) {
      const res = lookupDatacenterAsn(residentialIp);
      assert.strictEqual(res.isDatacenterProxy, false, `Expected ${residentialIp} to be clean`);
      assert.strictEqual(res.provider, null);
    }
  });

  await test('escalates FraudService velocityZScore by +1.5 standard deviations for datacenter IPs', async () => {
    const svc = new FraudService();
    const baseInput = {
      campaignId: 'cmp-asn-1',
      affiliateAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      clickTimestamp: '2026-12-08T10:00:00.000Z',
      conversionTimestamp: '2026-12-08T10:00:30.000Z',
      ipHash: 'abcdef1234567890',
      velocityPerMinute: 4.0,
      campaignMeanVelocity: 2.0,
      campaignStdDev: 1.0,
    };

    const clean = await svc.evaluateRisk({ ...baseInput, ipAddress: '73.162.45.12' });
    assert.strictEqual(clean.isDatacenterProxy, false);
    assert.strictEqual(clean.velocityZScore, 2.0);
    assert.strictEqual(clean.riskLevel, 'MEDIUM');

    const datacenter = await svc.evaluateRisk({ ...baseInput, ipAddress: '95.216.100.5' });
    assert.strictEqual(datacenter.isDatacenterProxy, true);
    assert.strictEqual(datacenter.datacenterProvider, 'Hetzner');
    assert.strictEqual(datacenter.velocityZScore, 3.5);
    assert.strictEqual(datacenter.riskLevel, 'HIGH');
    assert.strictEqual(datacenter.isAnomaly, true);
  });

  console.log(`\n✅ ASN datacenter lookup tests passed: ${passed}/${passed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
