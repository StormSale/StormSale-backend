import assert from 'assert';
import { ShortLinkService, ShortLinkError } from '../services/shortlink.service';

const OWNER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

async function run() {
  const svc = new ShortLinkService();
  const slug = `arch-${Date.now()}`;
  await svc.createShortLink({
    slug,
    targetUrl: 'https://stormsale.io/promo',
    campaignId: 'camp-72',
    affiliateWallet: OWNER,
  });

  // Resolve increments clicks
  const resolved = await svc.resolveShortLink(slug, 'iphash-1');
  assert.ok(resolved && resolved.clicksCount >= 1);

  // Non-owner cannot reset
  await assert.rejects(
    () => svc.resetShortLinkStats(slug, OTHER),
    (e: unknown) => e instanceof ShortLinkError && e.statusCode === 403
  );

  // Owner resets stats to 0
  const reset = await svc.resetShortLinkStats(slug, OWNER);
  assert.strictEqual(reset.clicksCount, 0);

  // Non-owner cannot archive
  await assert.rejects(
    () => svc.archiveShortLink(slug, OTHER),
    (e: unknown) => e instanceof ShortLinkError && e.statusCode === 403
  );

  // Owner archives link -> subsequent resolve throws 410 Gone
  const archived = await svc.archiveShortLink(slug, OWNER);
  assert.strictEqual(archived.archived, true);
  await assert.rejects(
    () => svc.resolveShortLink(slug, 'iphash-2'),
    (e: unknown) => e instanceof ShortLinkError && e.statusCode === 410
  );

  console.log('PASS: shortlink-archive-reset.test.ts (5 assertions)');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
