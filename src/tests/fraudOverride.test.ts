process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { app } from '../app';
import { prisma } from '../config/prisma';

const OWNER_WALLET = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const VIEWER_WALLET = 'GCLXJ7D53VN4CWWY4Q3J7JFLBZZWEMDGYZZ677X64M35G4WWTEST2222';
const AFF_WALLET = 'GDZ3A7OQG6FHKH6R3O2XZS5G442XMQ34F35Z4U5Q73A4H6Z3J2B5TEST';

async function run() {
  const org = await prisma.organization.create({
    data: {
      name: 'FlashMob Brand',
      ownerAddress: OWNER_WALLET,
    },
  });

  await prisma.fraudRecord.create({
    data: {
      campaignId: 'cmp-override-1',
      affiliateAddress: AFF_WALLET,
      riskLevel: 'CRITICAL',
      velocityZScore: 4.5,
      isAnomaly: true,
      isPaused: true,
      reason: 'High burst velocity',
    },
  });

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
    await test('rejects unauthorized caller with 403 Forbidden', async () => {
      const res = await fetch(`${baseUrl}/api/fraud/affiliate/${AFF_WALLET}/override`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-wallet-address': VIEWER_WALLET,
        },
        body: JSON.stringify({
          isPaused: false,
          notes: 'Unauthorized unpause attempt',
          orgId: org.id,
        }),
      });
      assert.strictEqual(res.status, 403);
    });

    await test('allows organization owner to unpause affiliate with audit notes and reviewer wallet', async () => {
      const res = await fetch(`${baseUrl}/api/fraud/affiliate/${AFF_WALLET}/override`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-wallet-address': OWNER_WALLET,
        },
        body: JSON.stringify({
          isPaused: false,
          notes: 'Verified live-stream flash mob traffic spike',
          orgId: org.id,
        }),
      });
      assert.strictEqual(res.status, 200);
      const data = (await res.json()) as {
        isPaused: boolean;
        reviewerWallet: string;
        updatedRecords: number;
      };
      assert.strictEqual(data.isPaused, false);
      assert.strictEqual(data.reviewerWallet, OWNER_WALLET.toLowerCase());
      assert.strictEqual(data.updatedRecords, 1);

      const profileRes = await fetch(`${baseUrl}/api/fraud/affiliate/${AFF_WALLET}`);
      const profile = (await profileRes.json()) as { isPaused: boolean; latestRecord: { reason: string } };
      assert.strictEqual(profile.isPaused, false);
      assert.ok(profile.latestRecord.reason.includes(OWNER_WALLET.toLowerCase()));
      assert.ok(profile.latestRecord.reason.includes('Verified live-stream flash mob'));
    });

    await test('returns 404 when organization does not exist', async () => {
      const res = await fetch(`${baseUrl}/api/fraud/affiliate/${AFF_WALLET}/override`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-wallet-address': OWNER_WALLET,
        },
        body: JSON.stringify({
          isPaused: false,
          notes: 'Valid notes',
          orgId: 'org-nonexistent',
        }),
      });
      assert.strictEqual(res.status, 404);
    });

    console.log(`\n✅ Fraud override dispute tests passed: ${passed}/${passed}`);
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
