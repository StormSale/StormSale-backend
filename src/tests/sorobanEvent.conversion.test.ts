import assert from 'assert';
import { prisma } from '../config/prisma';
import { parseConversionSorobanEvent } from '../parsers/sorobanEvent.parser';
import { ReferralService } from '../services/referral.service';

async function run() {
  let passed = 0;

  // Test 1: Decode conversion_logged from i128 Stroops to XLM
  const conv = parseConversionSorobanEvent({
    txHash: 'tx-conv-100',
    eventIndex: 0,
    topics: [{ sym: 'conversion_logged' }],
    value: {
      onChainId: { u32: 7 },
      affiliateAddress: { address: 'GAFFILIATE123' },
      saleAmount: { i128: '1000000000' },        // 100 XLM
      directCommission: { i128: '80000000' },    // 8 XLM
      overrideCommission: { i128: '20000000' },  // 2 XLM
    },
  });
  assert.ok(conv && conv.type === 'conversion_logged');
  assert.strictEqual(conv.saleAmountXlm, 100);
  assert.strictEqual(conv.directCommissionXlm, 8);
  assert.strictEqual(conv.overrideCommissionXlm, 2);
  passed++;

  // Test 2: Decode commission_paid
  const paid = parseConversionSorobanEvent({
    txHash: 'tx-paid-101',
    eventIndex: 1,
    topics: [{ sym: 'commission_paid' }],
    value: {
      onChainId: { u32: 7 },
      affiliateAddress: { address: 'GAFFILIATE123' },
      amount: { i128: '80000000' },
    },
  });
  assert.ok(paid && paid.type === 'commission_paid');
  assert.strictEqual(paid.payoutAmountXlm, 8);
  passed++;

  // Test 3: Apply conversion_logged updates ReferralRelation, Campaign budget, and fires webhook
  const relationState = { id: 'rel-1', childAddress: 'gaffiliate123', salesVolumeXlm: 50, overrideEarnedXlm: 1, salesCount: 1 };
  const campaignState = { id: 'camp-7', onChainId: '7', budget: 500 };
  const webhooks: any[] = [];

  const origRefFind = prisma.referralRelation.findUnique;
  const origRefUpd = prisma.referralRelation.update;
  const origCampFind = prisma.campaign.findUnique;
  const origCampUpd = prisma.campaign.update;

  try {
    (prisma.referralRelation as any).findUnique = async () => relationState;
    (prisma.referralRelation as any).update = async ({ data }: any) => {
      relationState.salesVolumeXlm += data.salesVolumeXlm.increment;
      relationState.overrideEarnedXlm += data.overrideEarnedXlm.increment;
      relationState.salesCount += data.salesCount.increment;
      return relationState;
    };
    (prisma.campaign as any).findUnique = async () => campaignState;
    (prisma.campaign as any).update = async ({ data }: any) => {
      campaignState.budget = data.budget;
      return campaignState;
    };

    const svc = new ReferralService();
    await svc.applyConversionLoggedEvent(conv!, async (ev, payload) => {
      webhooks.push({ ev, payload });
    });
    assert.strictEqual(relationState.salesVolumeXlm, 150);
    assert.strictEqual(relationState.overrideEarnedXlm, 3);
    assert.strictEqual(relationState.salesCount, 2);
    assert.strictEqual(campaignState.budget, 490);
    assert.strictEqual(webhooks.length, 1);
    assert.strictEqual(webhooks[0].ev, 'conversion_logged');
    passed++;

    await svc.applyCommissionPaidEvent(paid!, async (ev, payload) => {
      webhooks.push({ ev, payload });
    });
    assert.strictEqual(webhooks.length, 2);
    assert.strictEqual(webhooks[1].ev, 'commission_paid');
    passed++;
  } finally {
    (prisma.referralRelation as any).findUnique = origRefFind;
    (prisma.referralRelation as any).update = origRefUpd;
    (prisma.campaign as any).findUnique = origCampFind;
    (prisma.campaign as any).update = origCampUpd;
  }

  console.log(`✔ sorobanEvent.conversion.test.ts: ${passed}/4 tests passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
