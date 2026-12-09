import assert from 'assert';
import { prisma } from '../config/prisma';
import { parseCampaignSorobanEvent } from '../parsers/sorobanEvent.parser';
import { CampaignService } from '../services/campaign.service';

async function run() {
  let passed = 0;

  const created = parseCampaignSorobanEvent({
    txHash: 'tx-create-001',
    eventIndex: 0,
    topics: [{ sym: 'campaign_created' }],
    value: {
      onChainId: { u32: 42 },
      advertiser: { address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
      budget: { i128: '2500000000' },
      audience: { sym: 'B2B' },
    },
  });
  assert.ok(created && created.type === 'campaign_created');
  assert.strictEqual(created.onChainId, '42');
  assert.strictEqual(created.budgetXlm, 250);
  assert.strictEqual(created.audience, 'B2B');
  passed++;

  const funded = parseCampaignSorobanEvent({
    txHash: 'tx-fund-002',
    eventIndex: 1,
    topics: [{ sym: 'campaign_funded' }],
    value: {
      on_chain_id: { u32: 42 },
      funder: { address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
      amount: { i128: '1000000000' },
    },
  });
  assert.ok(funded && funded.type === 'campaign_funded');
  assert.strictEqual(funded.amountXlm, 100);
  passed++;

  const op = parseCampaignSorobanEvent({
    txHash: 'tx-op-003',
    eventIndex: 2,
    topics: [{ sym: 'operator_updated' }],
    value: {
      onChainId: { u32: 42 },
      operator: { address: 'GDOPERATOR123' },
      role: { sym: 'MANAGER' },
      active: { bool: true },
    },
  });
  assert.ok(op && op.type === 'operator_updated');
  assert.strictEqual(op.operator, 'GDOPERATOR123');
  assert.strictEqual(op.active, true);
  passed++;

  const unknown = parseCampaignSorobanEvent({
    txHash: 'tx-unk',
    topics: [{ sym: 'unrelated_event' }],
    value: {},
  });
  assert.strictEqual(unknown, null);
  passed++;

  const campaigns = new Map<string, any>();
  const origUserFind = prisma.user.findUnique;
  const origUserCreate = prisma.user.create;
  const origCampUpsert = prisma.campaign.upsert;
  const origCampUpdate = prisma.campaign.update;
  try {
    (prisma.user as any).findUnique = async () => ({ id: 'u1', walletAddress: 'gbbd...' });
    (prisma.user as any).create = async ({ data }: any) => ({ id: 'u1', ...data });
    (prisma.campaign as any).upsert = async ({ where, create }: any) => {
      const rec = { id: 'c1', ...create };
      campaigns.set(where.onChainId, rec);
      return rec;
    };
    (prisma.campaign as any).update = async ({ where, data }: any) => {
      const rec = campaigns.get(where.onChainId);
      rec.budget += data.budget.increment;
      return rec;
    };

    const svc = new CampaignService();
    const syncedCreate = await svc.syncSorobanCampaignEvent(created!);
    assert.strictEqual((syncedCreate as any).budget, 250);
    const syncedFund = await svc.syncSorobanCampaignEvent(funded!);
    assert.strictEqual((syncedFund as any).budget, 350);
    passed++;
  } finally {
    (prisma.user as any).findUnique = origUserFind;
    (prisma.user as any).create = origUserCreate;
    (prisma.campaign as any).upsert = origCampUpsert;
    (prisma.campaign as any).update = origCampUpdate;
  }

  console.log(`✔ sorobanEvent.campaign.test.ts: ${passed}/5 tests passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
