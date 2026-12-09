process.env.NODE_ENV = 'test';

import assert from 'assert';
import { detectBot, isBotUserAgent } from '../utils/botDetector';
import { ShortLinkService } from '../services/shortlink.service';
import { prisma } from '../config/prisma';

async function runBotDetectorTests() {
  let passed = 0;

  // 1. Flag known crawlers & CLI tools
  const botAgents = [
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Twitterbot/1.0',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'curl/8.5.0',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'python-requests/2.31.0',
  ];
  for (const ua of botAgents) {
    const res = detectBot(ua);
    assert.strictEqual(res.isBot, true, `Expected bot for UA: ${ua}`);
    assert.ok(res.matchedPattern, `Expected matchedPattern for UA: ${ua}`);
  }
  passed++;

  // 2. Allow standard desktop & mobile browsers
  const humanAgents = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0',
  ];
  for (const ua of humanAgents) {
    assert.strictEqual(isBotUserAgent(ua), false, `Expected human for UA: ${ua}`);
  }
  passed++;

  // 3. Handle empty/undefined UA safely
  assert.strictEqual(isBotUserAgent(undefined), false);
  assert.strictEqual(isBotUserAgent(''), false);
  passed++;

  // 4. ShortLinkService excludes bot clicks from billable metrics while still resolving
  const svc = new ShortLinkService();
  const wallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const link = await svc.createShortLink({
    slug: 'bot-filter-test',
    targetUrl: 'https://stormsale.io/promo',
    campaignId: 'cmp-bot-test-1',
    affiliateWallet: wallet,
  });
  assert.strictEqual(link.clicksCount, 0);

  const botResolve = await svc.resolveShortLink('bot-filter-test', 'hash-bot-1', 'src1', 'Twitterbot/1.0');
  assert.ok(botResolve);
  assert.strictEqual(botResolve.targetUrl, 'https://stormsale.io/promo');
  assert.strictEqual(botResolve.isBot, true);
  assert.strictEqual(botResolve.clicksCount, 0, 'Bot click must not increment billable clicksCount');
  passed++;

  // 5. Human click increments billable clicksCount and appears in billable clicks
  const humanResolve = await svc.resolveShortLink(
    'bot-filter-test',
    'hash-human-1',
    'src1',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
  );
  assert.ok(humanResolve);
  assert.strictEqual(humanResolve.isBot, false);
  assert.strictEqual(humanResolve.clicksCount, 1, 'Human click must increment clicksCount');

  const allClicks = await prisma.click.findMany({ where: { campaignId: 'cmp-bot-test-1' } });
  const billableClicks = await svc.getBillableClicks('cmp-bot-test-1', wallet);
  assert.strictEqual(allClicks.length, 2, 'Both bot and human clicks should be recorded');
  assert.strictEqual(billableClicks.length, 1, 'Only human click should appear in billable metrics');
  assert.strictEqual(billableClicks[0].ipHash, 'hash-human-1');
  passed++;

  console.log(`PASS: botDetector.test.ts (${passed} test groups passed, 0 failed)`);
}

runBotDetectorTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
