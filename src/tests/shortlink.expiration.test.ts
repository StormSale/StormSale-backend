process.env.NODE_ENV = 'test';

import assert from 'assert';
import { ShortLinkService } from '../services/shortlink.service';
import { prisma } from '../config/prisma';

async function runExpirationTests() {
  const svc = new ShortLinkService();
  const wallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  let passed = 0;

  // 1. Active link (future expiresAt) redirects to targetUrl
  const futureDate = new Date(Date.now() + 3600 * 1000).toISOString();
  await svc.createShortLink({
    slug: 'active-deal',
    targetUrl: 'https://stormsale.io/flash-deal',
    campaignId: 'cmp-exp-1',
    affiliateWallet: wallet,
    expiresAt: futureDate,
    fallbackUrl: 'https://stormsale.io/fallback',
  });
  const activeRes = await svc.resolveShortLink('active-deal', 'ip-active');
  assert.ok(activeRes);
  assert.strictEqual(activeRes.targetUrl, 'https://stormsale.io/flash-deal');
  assert.strictEqual(activeRes.isExpiredRedirect, false);
  passed++;

  // 2. Expired link with fallbackUrl redirects to fallbackUrl
  const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
  await svc.createShortLink({
    slug: 'expired-with-fallback',
    targetUrl: 'https://stormsale.io/expired-deal',
    campaignId: 'cmp-exp-2',
    affiliateWallet: wallet,
    expiresAt: pastDate,
    fallbackUrl: 'https://stormsale.io/evergreen-deals',
  });
  const expRes = await svc.resolveShortLink('expired-with-fallback', 'ip-exp-1');
  assert.ok(expRes);
  assert.strictEqual(expRes.targetUrl, 'https://stormsale.io/evergreen-deals');
  assert.strictEqual(expRes.originalTargetUrl, 'https://stormsale.io/expired-deal');
  assert.strictEqual(expRes.isExpiredRedirect, true);
  passed++;

  // 3. Expired link with null fallbackUrl redirects to campaign homepage
  await svc.createShortLink({
    slug: 'expired-no-fallback',
    targetUrl: 'https://stormsale.io/expired-deal-2',
    campaignId: 'cmp-exp-3',
    affiliateWallet: wallet,
    expiresAt: pastDate,
    fallbackUrl: null,
  });
  const expNoFallbackRes = await svc.resolveShortLink('expired-no-fallback', 'ip-exp-2');
  assert.ok(expNoFallbackRes);
  assert.strictEqual(expNoFallbackRes.targetUrl, '/campaigns/cmp-exp-3');
  assert.strictEqual(expNoFallbackRes.isExpiredRedirect, true);
  passed++;

  // 4. Click records persist isExpiredRedirect flag accurately
  const clicksActive = await prisma.click.findMany({ where: { campaignId: 'cmp-exp-1' } });
  const clicksExpired = await prisma.click.findMany({ where: { campaignId: 'cmp-exp-2' } });
  assert.strictEqual(clicksActive.length, 1);
  assert.strictEqual((clicksActive[0] as any).isExpiredRedirect, false);
  assert.strictEqual(clicksExpired.length, 1);
  assert.strictEqual((clicksExpired[0] as any).isExpiredRedirect, true);
  passed++;

  console.log(`PASS: shortlink.expiration.test.ts (${passed} test groups passed, 0 failed)`);
}

runExpirationTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
