import assert from 'assert';
import {
  parseSorobanConversionEvent,
  stroopsToXlm,
} from '../parsers/sorobanEvent.parser';
import { ReferralService } from '../services/referral.service';
import { CampaignService } from '../services/campaign.service';
import { OrganizationService } from '../services/organization.service';

async function runTests() {
  console.log('Running Soroban Conversion & Commission Event Parser tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('decodes i128 Stroops to XLM accurately', async () => {
    const res = stroopsToXlm('1250000000');
    assert.strictEqual(res.stroops, BigInt('1250000000'));
    assert.strictEqual(res.xlm, 125);
  });

  await test('parses conversion_logged and commission_paid topics', async () => {
    const conv = parseSorobanConversionEvent({
      topic: ['conversion_logged'],
      value: {
        onChainId: 'cmp-onchain-90',
        affiliateAddress: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',
        saleAmount: '1000000000',
        directCommission: '80000000',
        overrideCommission: '20000000',
      },
      txHash: 'tx-conv-1',
    });
    assert.ok(conv && conv.type === 'conversion_logged');
    assert.strictEqual(conv.saleAmountXlm, 100);
    assert.strictEqual(conv.directCommissionXlm, 8);
    assert.strictEqual(conv.overrideCommissionXlm, 2);

    const paid = parseSorobanConversionEvent({
      topic: ['commission_paid'],
      value: {
        onChainId: 'cmp-onchain-90',
        affiliateAddress: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',
        amount: '50000000',
        isOverride: true,
      },
    });
    assert.ok(paid && paid.type === 'commission_paid');
    assert.strictEqual(paid.amountXlm, 5);
    assert.strictEqual(paid.isOverride, true);
  });

  await test('ingests conversion_logged event, updates ReferralRelation & Campaign budget, and notifies advertiser webhook', async () => {
    const orgService = new OrganizationService();
    const campaignService = new CampaignService();
    const referralService = new ReferralService();

    const advertiserWallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const affiliateWallet = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
    const recruiterWallet = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';

    const org = await orgService.createOrganization({
      name: 'Conversion Test Org',
      ownerAddress: advertiserWallet,
    });

    await campaignService.createCampaign({
      title: 'Conversion Event Test Campaign',
      description: 'Testing Soroban conversion_logged event ingestion',
      tags: 'stellar,conversion',
      onChainId: 'onchain-conv-90',
      advertiserWallet,
      organizationId: org.id,
      budget: 500,
    });

    await referralService.registerReferral({
      recruiterAddress: recruiterWallet,
      childAddress: affiliateWallet,
    });

    const notified: Array<{ orgId: string; eventType: string }> = [];
    const result = await referralService.ingestSorobanConversionEvent(
      {
        topic: ['conversion_logged'],
        value: {
          onChainId: 'onchain-conv-90',
          affiliateAddress: affiliateWallet,
          saleAmount: '2000000000', // 200 XLM
          directCommission: '160000000', // 16 XLM
          overrideCommission: '40000000', // 4 XLM
        },
        txHash: 'tx-90-test',
      },
      (organizationId, eventType) => {
        notified.push({ orgId: organizationId, eventType });
      },
    );

    assert.ok(result);
    assert.strictEqual(result.webhookDispatched, true);
    assert.strictEqual(notified.length, 1);
    assert.strictEqual(notified[0].orgId, org.id);
    assert.strictEqual(notified[0].eventType, 'conversion_logged');

    const rel = result.updatedRelation as {
      salesVolumeXlm: number;
      overrideEarnedXlm: number;
      salesCount: number;
    };
    assert.strictEqual(rel.salesVolumeXlm, 200);
    assert.strictEqual(rel.overrideEarnedXlm, 4);
    assert.strictEqual(rel.salesCount, 1);

    const cmp = result.updatedCampaign as { budget: number };
    assert.strictEqual(cmp.budget, 480);
  });

  console.log(`✔ All ${passed}/${passed} Soroban Conversion Event Parser tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
