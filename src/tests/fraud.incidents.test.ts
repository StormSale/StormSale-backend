process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { app } from '../app';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

async function reqJson(baseUrl: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() as any };
}

async function run() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const t0 = new Date('2026-12-08T10:00:00.000Z');
    // Seed 4 records: LOW, MEDIUM, HIGH, CRITICAL across 2 campaigns
    const cases = [
      { campaignId: 'cmp-audit-1', clickTimestamp: t0.toISOString(), conversionTimestamp: new Date(t0.getTime() + 10000).toISOString(), ipHash: 'hash11111111', velocityPerMinute: 1, campaignMeanVelocity: 2, campaignStdDev: 1 },
      { campaignId: 'cmp-audit-1', clickTimestamp: t0.toISOString(), conversionTimestamp: new Date(t0.getTime() + 10000).toISOString(), ipHash: 'hash22222222', velocityPerMinute: 4.2, campaignMeanVelocity: 2, campaignStdDev: 1 },
      { campaignId: 'cmp-audit-1', clickTimestamp: t0.toISOString(), conversionTimestamp: new Date(t0.getTime() + 500).toISOString(), ipHash: 'hash33333333', velocityPerMinute: 1, campaignMeanVelocity: 2, campaignStdDev: 1 },
      { campaignId: 'cmp-audit-2', clickTimestamp: t0.toISOString(), conversionTimestamp: new Date(t0.getTime() + 500).toISOString(), ipHash: 'hash44444444', velocityPerMinute: 10, campaignMeanVelocity: 2, campaignStdDev: 1 },
    ];
    for (const c of cases) {
      const r = await reqJson(baseUrl, 'POST', '/api/fraud/eval', { ...c, affiliateAddress: WALLET });
      assert.strictEqual(r.status, 200);
    }

    // 1. Filter by minRisk=HIGH (returns HIGH + CRITICAL = 2)
    const highRes = await reqJson(baseUrl, 'GET', '/api/fraud/incidents?minRisk=HIGH&limit=50');
    assert.strictEqual(highRes.status, 200);
    assert.strictEqual(highRes.data.total, 2);
    assert(highRes.data.items.every((x: any) => ['HIGH', 'CRITICAL'].includes(x.riskLevel)));
    console.log('  ✓ minRisk=HIGH returns HIGH and CRITICAL records only (2/2)');

    // 2. Filter by campaignId + minRisk=MEDIUM (returns MEDIUM + HIGH for cmp-audit-1 = 2)
    const cmpRes = await reqJson(baseUrl, 'GET', '/api/fraud/incidents?campaignId=cmp-audit-1&minRisk=MEDIUM');
    assert.strictEqual(cmpRes.status, 200);
    assert.strictEqual(cmpRes.data.total, 2);
    assert(cmpRes.data.items.every((x: any) => x.campaignId === 'cmp-audit-1'));
    console.log('  ✓ campaignId + minRisk=MEDIUM filters accurately');

    // 3. Filter by minRisk=CRITICAL (returns 1)
    const critRes = await reqJson(baseUrl, 'GET', '/api/fraud/incidents?minRisk=CRITICAL');
    assert.strictEqual(critRes.status, 200);
    assert.strictEqual(critRes.data.total, 1);
    assert.strictEqual(critRes.data.items[0].riskLevel, 'CRITICAL');
    console.log('  ✓ minRisk=CRITICAL filters accurately');

    // 4. Pagination limit=1 & offset=1
    const page1 = await reqJson(baseUrl, 'GET', '/api/fraud/incidents?minRisk=HIGH&limit=1&offset=0');
    assert.strictEqual(page1.data.items.length, 1);
    assert.strictEqual(page1.data.hasMore, true);
    const page2 = await reqJson(baseUrl, 'GET', '/api/fraud/incidents?minRisk=HIGH&limit=1&offset=1');
    assert.strictEqual(page2.data.items.length, 1);
    assert.strictEqual(page2.data.hasMore, false);
    console.log('  ✓ pagination limit/offset/hasMore works accurately');

    // 5. Invalid minRisk returns HTTP 400
    const badRes = await reqJson(baseUrl, 'GET', '/api/fraud/incidents?minRisk=SEVERE');
    assert.strictEqual(badRes.status, 400);
    console.log('  ✓ invalid minRisk returns HTTP 400');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

run()
  .then(() => {
    console.log('✔ Fraud incidents API tests PASSED (5/5)');
    process.exit(0);
  })
  .catch((err) => {
    console.error('✗ Fraud incidents API tests FAILED:', err);
    process.exit(1);
  });
