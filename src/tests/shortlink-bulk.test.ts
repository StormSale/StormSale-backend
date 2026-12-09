import assert from 'assert';
import { ShortLinkService } from '../services/shortlink.service';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

async function run() {
  const svc = new ShortLinkService();
  const channels = ['twitter', 'youtube', 'newsletter', 'telegram'];
  const links = await svc.createBulkShortLinks({
    campaignId: 'camp-bulk-71',
    affiliateWallet: WALLET,
    targetUrl: 'https://stormsale.io/offer',
    channels,
  });

  assert.strictEqual(links.length, 4);
  const slugs = new Set(links.map((l) => l.slug));
  assert.strictEqual(slugs.size, 4, 'All generated slugs must be distinct');

  for (const ch of channels) {
    const found = links.find((l) => l.channel === ch);
    assert.ok(found, `Expected link for channel ${ch}`);
    assert.strictEqual(found!.subId, ch);
    assert.ok(found!.targetUrl.includes(`subId=${ch}`));
  }

  console.log('PASS: shortlink-bulk.test.ts (4 channels verified)');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
