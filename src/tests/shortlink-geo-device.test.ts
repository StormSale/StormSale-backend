import assert from 'assert';
import { prisma } from '../config/prisma';
import {
  ShortLinkService,
  detectDeviceType,
  resolveCountryCode,
} from '../services/shortlink.service';

async function runTests() {
  // 1. Device type detection
  assert.strictEqual(
    detectDeviceType('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'),
    'MOBILE'
  );
  assert.strictEqual(
    detectDeviceType('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'),
    'MOBILE'
  );
  assert.strictEqual(
    detectDeviceType('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'),
    'TABLET'
  );
  assert.strictEqual(
    detectDeviceType('Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36'),
    'TABLET'
  );
  assert.strictEqual(
    detectDeviceType('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'),
    'DESKTOP'
  );
  assert.strictEqual(
    detectDeviceType('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Gecko/20100101 Firefox/122.0'),
    'DESKTOP'
  );
  assert.strictEqual(detectDeviceType(undefined), 'UNKNOWN');
  assert.strictEqual(detectDeviceType(''), 'UNKNOWN');
  assert.strictEqual(detectDeviceType('CustomBot/1.0'), 'UNKNOWN');

  // 2. Country code resolution
  assert.strictEqual(resolveCountryCode({ 'cf-ipcountry': 'us' }), 'US');
  assert.strictEqual(resolveCountryCode({ 'CF-IPCountry': ' de ' }), 'DE');
  assert.strictEqual(resolveCountryCode({ 'x-vercel-ip-country': 'UA' }), 'UA');
  assert.strictEqual(resolveCountryCode({ 'cloudfront-viewer-country': 'GB' }), 'GB');
  assert.strictEqual(resolveCountryCode({ 'x-country-code': 'JP' }), 'JP');
  assert.strictEqual(resolveCountryCode({ 'cf-ipcountry': 'XX' }), 'UNKNOWN');
  assert.strictEqual(resolveCountryCode({ 'cf-ipcountry': 'T1' }), 'UNKNOWN');
  assert.strictEqual(resolveCountryCode({ 'cf-ipcountry': 'INVALID' }), 'UNKNOWN');
  assert.strictEqual(resolveCountryCode({}), 'UNKNOWN');
  assert.strictEqual(resolveCountryCode(undefined), 'UNKNOWN');

  // 3. Service persistence of resolved countryCode and deviceType
  const originalFindUnique = prisma.shortLink.findUnique;
  const originalUpdate = prisma.shortLink.update;
  const originalClickCreate = prisma.click.create;

  const createdClicks: any[] = [];
  (prisma.shortLink as any).findUnique = async () => ({
    id: 'sl-1',
    slug: 'promo',
    targetUrl: 'https://example.com',
    campaignId: 'camp-1',
    affiliateWallet: 'gabc123',
    clicksCount: 4,
    campaign: { id: 'camp-1', title: 'Test' },
  });
  (prisma.shortLink as any).update = async () => ({});
  (prisma.click as any).create = async (args: any) => {
    createdClicks.push(args.data);
    return { id: 'clk-1', ...args.data };
  };

  try {
    const svc = new ShortLinkService();

    const res1 = await svc.resolveShortLink('promo', 'hashed-ip-1', 'twitter', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148',
      headers: { 'cf-ipcountry': 'pl' },
    });
    assert.ok(res1);
    assert.strictEqual(res1!.countryCode, 'PL');
    assert.strictEqual(res1!.deviceType, 'MOBILE');
    assert.strictEqual(createdClicks[0].countryCode, 'PL');
    assert.strictEqual(createdClicks[0].deviceType, 'MOBILE');

    // Missing headers fallback gracefully to UNKNOWN
    const res2 = await svc.resolveShortLink('promo', 'hashed-ip-2');
    assert.ok(res2);
    assert.strictEqual(res2!.countryCode, 'UNKNOWN');
    assert.strictEqual(res2!.deviceType, 'UNKNOWN');
    assert.strictEqual(createdClicks[1].countryCode, 'UNKNOWN');
    assert.strictEqual(createdClicks[1].deviceType, 'UNKNOWN');
  } finally {
    (prisma.shortLink as any).findUnique = originalFindUnique;
    (prisma.shortLink as any).update = originalUpdate;
    (prisma.click as any).create = originalClickCreate;
  }

  console.log('ALL shortlink geo/device tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
