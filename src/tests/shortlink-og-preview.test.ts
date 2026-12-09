import assert from 'node:assert/strict';
import { isSocialCrawler, renderOpenGraphPreviewHtml, escapeHtml } from '../utils/og-preview';

// 1. Social crawler detection
assert.equal(isSocialCrawler('TelegramBot (like TwitterBot)'), true);
assert.equal(isSocialCrawler('Twitterbot/1.0'), true);
assert.equal(isSocialCrawler('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'), true);
assert.equal(isSocialCrawler('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0'), false);
assert.equal(isSocialCrawler(undefined), false);

// 2. HTML escaping prevents XSS in OpenGraph tags
assert.equal(escapeHtml('A & "B" <script>'), 'A &amp; &quot;B&quot; &lt;script&gt;');

// 3. OpenGraph HTML output contains required meta tags + redirect
const html = renderOpenGraphPreviewHtml({
  title: 'StormSale Launch Deal',
  description: 'Earn 15% XLM commission on every verified referral.',
  imageUrl: 'https://cdn.stormsale.io/campaigns/launch.png',
  targetUrl: 'https://stormsale.io/deal?ref=123',
});

assert.ok(html.includes('<meta property="og:title" content="StormSale Launch Deal" />'));
assert.ok(html.includes('<meta property="og:image" content="https://cdn.stormsale.io/campaigns/launch.png" />'));
assert.ok(html.includes('<meta property="og:description" content="Earn 15% XLM commission on every verified referral." />'));
assert.ok(html.includes('<meta http-equiv="refresh" content="0;url=https://stormsale.io/deal?ref=123" />'));

console.log('shortlink-og-preview.test.ts: 10/10 assertions PASSED');
