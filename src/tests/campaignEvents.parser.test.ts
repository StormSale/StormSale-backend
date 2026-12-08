import assert from 'assert';
import { parseSorobanCampaignEvent } from '../parsers/sorobanEvent.parser';
import { CampaignService } from '../services/campaign.service';

async function runTests() {
  console.log('Running Soroban Campaign Event Parser tests...');
  const campaignService = new CampaignService();
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('decodes ScVal typed fields for campaign_created', async () => {
    const parsed = parseSorobanCampaignEvent({
      topic: ['campaign_created'],
      value: {
        onChainId: { type: 'u32', value: 8901 },
        advertiser: {
          type: 'address',
          value: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
        },
        budget: { type: 'i128', value: '3000000000' },
        audience: { type: 'symbol', value: 'B2B' },
      },
      txHash: 'tx-create-89',
    });

    assert.ok(parsed && parsed.type === 'campaign_created');
    assert.strictEqual(parsed.onChainId, '8901');
    assert.strictEqual(parsed.budgetXlm, 300);
    assert.strictEqual(parsed.audience, 'B2B');
  });

  await test('upserts campaign on campaign_created, increments budget on campaign_funded, and syncs operator_updated', async () => {
    const advertiser = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const operator = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

    const createdRes = await campaignService.syncSorobanCampaignEvent({
      topic: ['campaign_created'],
      value: {
        onChainId: { type: 'u32', value: 8902 },
        advertiser: { type: 'address', value: advertiser },
        budget: { type: 'i128', value: '5000000000' }, // 500 XLM
        audience: { type: 'symbol', value: 'B2B' },
      },
    });
    assert.ok(createdRes && createdRes.campaign);
    const createdCampaign = createdRes.campaign as { onChainId: string; budget: number; audience: string };
    assert.strictEqual(createdCampaign.onChainId, '8902');
    assert.strictEqual(createdCampaign.budget, 500);
    assert.strictEqual(createdCampaign.audience, 'B2B');

    const fundedRes = await campaignService.syncSorobanCampaignEvent({
      topic: ['campaign_funded'],
      value: {
        onChainId: { type: 'u32', value: 8902 },
        amount: { type: 'i128', value: '2500000000' }, // +250 XLM
      },
    });
    assert.ok(fundedRes && fundedRes.campaign);
    assert.strictEqual((fundedRes.campaign as { budget: number }).budget, 750);

    const opRes = await campaignService.syncSorobanCampaignEvent({
      topic: ['operator_updated'],
      value: {
        onChainId: { type: 'u32', value: 8902 },
        operator: { type: 'address', value: operator },
        authorized: true,
      },
    });
    assert.ok(opRes && opRes.campaign);
    assert.ok(
      (opRes.campaign as { tags: string }).tags.includes(`operator:${operator.toLowerCase()}:active`),
    );
  });

  await test('returns null for unrelated event topics', async () => {
    const res = await campaignService.syncSorobanCampaignEvent({
      topic: ['other_event'],
      value: {},
    });
    assert.strictEqual(res, null);
  });

  console.log(`✔ All ${passed}/${passed} Soroban Campaign Event Parser tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
