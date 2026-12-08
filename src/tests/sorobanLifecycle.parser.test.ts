import assert from 'assert';
import {
  parseSorobanLifecycleEvent,
  stroopsToXlm,
} from '../parsers/sorobanEvent.parser';
import { CampaignService } from '../services/campaign.service';
import { ShortLinkService } from '../services/shortlink.service';

async function runTests() {
  console.log('Running Soroban Lifecycle Event Parser tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('decodes i128 Stroops to XLM accurately', async () => {
    const res = stroopsToXlm('2500000000');
    assert.strictEqual(res.stroops, BigInt("2500000000"));
    assert.strictEqual(res.xlm, 250);
  });

  await test('parses escrow_refunded and ttl_extended events', async () => {
    const refund = parseSorobanLifecycleEvent({
      topic: ['escrow_refunded'],
      value: {
        onChainId: 'onchain-refund-1',
        refundedAmount: '5000000000',
        advertiser: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      },
      txHash: 'abc123',
    });
    assert.ok(refund && refund.type === 'escrow_refunded');
    assert.strictEqual(refund.onChainId, 'onchain-refund-1');
    assert.strictEqual(refund.refundedAmountXlm, 500);
    assert.strictEqual(refund.status, 'REFUNDED');

    const ttl = parseSorobanLifecycleEvent({
      topic: ['ttl_extended'],
      value: {
        onChainId: 'onchain-refund-1',
        extendToLedger: 1200,
      },
      ledger: 1000,
      ledgerClosedAt: '2026-12-08T18:00:00.000Z',
    });
    assert.ok(ttl && ttl.type === 'ttl_extended');
    assert.strictEqual(ttl.extendToLedger, 1200);
    assert.strictEqual(ttl.expiresAt.toISOString(), '2026-12-08T18:16:40.000Z');

    const ignored = parseSorobanLifecycleEvent({
      topic: ['unknown_event'],
      value: {},
    });
    assert.strictEqual(ignored, null);
  });

  await test('updates campaign TTL, refunds budget to 0, and blocks shortlink redirects', async () => {
    const campaignService = new CampaignService();
    const shortLinkService = new ShortLinkService();

    const campaign = await campaignService.createCampaign({
      title: 'Escrow Lifecycle Test Campaign',
      description: 'Testing on-chain refund and TTL extension events',
      tags: 'stellar,escrow',
      onChainId: 'onchain-lifecycle-91',
      advertiserWallet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      budget: 1000,
    });

    const link = await shortLinkService.createShortLink({
      slug: 'refund-test-link',
      targetUrl: 'https://stormsale.io/offer',
      campaignId: campaign.id,
      affiliateWallet: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',
    });

    // Active campaign resolves normally
    const beforeRefund = await shortLinkService.resolveShortLink(link.slug, 'iphash1');
    assert.ok(beforeRefund && beforeRefund.clicksCount === 1);

    // Apply ttl_extended event
    const extended = await campaignService.applySorobanLifecycleEvent({
      topic: ['campaign_ttl_extended'],
      value: {
        onChainId: 'onchain-lifecycle-91',
        expiresAt: '2027-01-01T00:00:00.000Z',
      },
    });
    assert.ok(extended);
    assert.strictEqual(
      (extended as { onChainTtlExpiresAt?: Date }).onChainTtlExpiresAt?.toISOString(),
      '2027-01-01T00:00:00.000Z',
    );

    // Apply escrow_refunded event
    const refunded = await campaignService.applySorobanLifecycleEvent({
      topic: ['escrow_refunded'],
      value: {
        onChainId: 'onchain-lifecycle-91',
        refundedAmount: '10000000000',
      },
    });
    assert.ok(refunded);
    assert.strictEqual(refunded.budget, 0);
    assert.strictEqual((refunded as { status?: string }).status, 'REFUNDED');

    // Refunded campaign must block new click redirects
    const afterRefund = await shortLinkService.resolveShortLink(link.slug, 'iphash2');
    assert.strictEqual(afterRefund, null);
  });

  console.log(`✔ All ${passed}/${passed} Soroban Lifecycle Event Parser tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
