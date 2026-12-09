import assert from 'assert';
import { prisma } from '../config/prisma';
import { parseLifecycleSorobanEvent } from '../parsers/sorobanEvent.parser';
import { CampaignService } from '../services/campaign.service';

async function run() {
  let passed = 0;
  const fixedNow = 1_733_700_000_000;

  // Test 1: Parse escrow_refunded
  const refunded = parseLifecycleSorobanEvent({
    txHash: 'tx-ref-1',
    eventIndex: 0,
    topics: [{ sym: 'escrow_refunded' }],
    value: {
      onChainId: { u32: 19 },
      advertiser: { address: 'GADV123' },
      amount: { i128: '1500000000' },
    },
  });
  assert.ok(refunded && refunded.type === 'escrow_refunded');
  assert.strictEqual(refunded.onChainId, '19');
  assert.strictEqual(refunded.refundedXlm, 150);
  passed++;

  // Test 2: Parse ttl_extended and compute expiry timestamp
  const ttlEv = parseLifecycleSorobanEvent(
    {
      txHash: 'tx-ttl-2',
      eventIndex: 1,
      topics: [{ sym: 'ttl_extended' }],
      value: {
        onChainId: { u32: 19 },
        extend_to: { u32: 1000 },
      },
    },
    fixedNow
  );
  assert.ok(ttlEv && ttlEv.type === 'ttl_extended');
  assert.strictEqual(ttlEv.expiresAt.getTime(), fixedNow + 1000 * 5 * 1000);
  passed++;

  // Test 3: Refund zeroes campaign budget, sets status REFUNDED, and blocks redirects
  const camp = { id: 'c-19', onChainId: '19', budget: 150 };
  const origUpd = prisma.campaign.update;
  try {
    (prisma.campaign as any).update = async ({ data }: any) => {
      camp.budget = data.budget;
      return camp;
    };
    const svc = new CampaignService();
    assert.strictEqual(svc.isCampaignAcceptingRedirects('19', 150), true);

    const ttlRes = await svc.handleLifecycleSorobanEvent(ttlEv!);
    assert.strictEqual(ttlRes.onChainTtlExpiresAt?.getTime(), fixedNow + 5_000_000);

    const refRes = await svc.handleLifecycleSorobanEvent(refunded!);
    assert.strictEqual(camp.budget, 0);
    assert.strictEqual(refRes.status, 'REFUNDED');
    assert.strictEqual(svc.isCampaignAcceptingRedirects('19', camp.budget), false);
    passed++;
  } finally {
    (prisma.campaign as any).update = origUpd;
  }

  console.log(`✔ sorobanEvent.lifecycle.test.ts: ${passed}/3 tests passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
