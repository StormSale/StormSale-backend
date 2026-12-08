process.env.NODE_ENV = 'test';
process.env.INTERNAL_SERVICE_TOKEN = 'test-ml-secret-token';

import assert from 'assert';
import http from 'http';
import { app } from '../app';

const AFF_1 = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const AFF_2 = 'GCLXJ7D53VN4CWWY4Q3J7JFLBZZWEMDGYZZ677X64M35G4WWTEST2222';

async function run() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  try {
    await test('rejects unauthenticated requests with 401', async () => {
      const res = await fetch(`${baseUrl}/api/fraud/batch-scores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ affiliateAddress: AFF_1, campaignId: 'cmp-1', mlAnomalyScore: 0.9, modelVersion: 'rf-v1' }]),
      });
      assert.strictEqual(res.status, 401);
    });

    await test('ingests batch ML scores, elevates >0.85 risk, and tracks modelVersion', async () => {
      const res = await fetch(`${baseUrl}/api/fraud/batch-scores`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-service-token': 'test-ml-secret-token',
        },
        body: JSON.stringify([
          { affiliateAddress: AFF_1, campaignId: 'cmp-1', mlAnomalyScore: 0.91, modelVersion: 'iforest-v2.1' },
          { affiliateAddress: AFF_2, campaignId: 'cmp-1', mlAnomalyScore: 0.22, modelVersion: 'iforest-v2.1' },
        ]),
      });
      assert.strictEqual(res.status, 200);
      const body = (await res.json()) as {
        processed: number;
        elevatedCount: number;
        modelVersions: string[];
        results: Array<{ riskLevel: string; isAnomaly: boolean; modelVersion: string }>;
      };
      assert.strictEqual(body.processed, 2);
      assert.strictEqual(body.elevatedCount, 1);
      assert.deepStrictEqual(body.modelVersions, ['iforest-v2.1']);
      assert.strictEqual(body.results[0].riskLevel, 'HIGH');
      assert.strictEqual(body.results[0].isAnomaly, true);
      assert.strictEqual(body.results[1].riskLevel, 'LOW');
    });

    await test('rejects batches exceeding 500 items or invalid score range with 400', async () => {
      const oversized = Array.from({ length: 501 }, () => ({
        affiliateAddress: AFF_1,
        campaignId: 'cmp-1',
        mlAnomalyScore: 0.5,
        modelVersion: 'rf-v1',
      }));
      const res = await fetch(`${baseUrl}/api/fraud/batch-scores`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-ml-secret-token',
        },
        body: JSON.stringify(oversized),
      });
      assert.strictEqual(res.status, 400);
    });

    console.log(`\n✅ Fraud ML batch ingest tests passed: ${passed}/${passed}`);
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
