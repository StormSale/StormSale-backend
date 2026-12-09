import assert from 'assert';
import { Request, Response } from 'express';
import { prisma } from '../config/prisma';
import {
  ShortLinkService,
  parseAttributionParams,
  mergeAttributionIntoUrl
} from '../services/shortlink.service';
import { ShortLinkController } from '../controllers/shortlink.controller';

function createMockRes() {
  let statusCode = 0;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

async function runTests() {
  console.log('Running short link subId & UTM attribution propagation tests (#61)...');

  // 1. Parse subId and UTM query params cleanly (trims whitespace, ignores unknown/empty)
  {
    const parsed = parseAttributionParams({
      subId: '  fb_ad_42  ',
      utm_source: 'twitter',
      utm_medium: 'cpc',
      utm_campaign: 'q4_launch',
      utm_term: '',
      utm_content: ['banner_a', 'banner_b'],
      unrelated: 'ignored'
    });
    assert.deepStrictEqual(parsed, {
      subId: 'fb_ad_42',
      utm_source: 'twitter',
      utm_medium: 'cpc',
      utm_campaign: 'q4_launch',
      utm_content: 'banner_a'
    });
  }

  // 2. Append attribution params cleanly to bare targetUrl
  {
    const merged = mergeAttributionIntoUrl('https://merchant.example/shop', {
      subId: 'camp_01',
      utm_source: 'x',
      utm_medium: 'social',
      utm_campaign: 'stellar_wave'
    });
    const u = new URL(merged);
    assert.strictEqual(u.origin + u.pathname, 'https://merchant.example/shop');
    assert.strictEqual(u.searchParams.get('subId'), 'camp_01');
    assert.strictEqual(u.searchParams.get('utm_source'), 'x');
    assert.strictEqual(u.searchParams.get('utm_medium'), 'social');
    assert.strictEqual(u.searchParams.get('utm_campaign'), 'stellar_wave');
  }

  // 3. Preserve existing targetUrl query params and hash fragment without corruption
  {
    const merged = mergeAttributionIntoUrl(
      'https://merchant.example/product?sku=XL-99&ref=partner+1#pricing',
      {
        subId: 'ig_story_7',
        utm_source: 'instagram',
        utm_medium: 'story',
        utm_campaign: 'holiday_drop'
      }
    );
    const u = new URL(merged);
    assert.strictEqual(u.searchParams.get('sku'), 'XL-99', 'Existing sku param must be preserved');
    assert.strictEqual(u.searchParams.get('ref'), 'partner 1', 'Existing encoded ref param must be preserved');
    assert.strictEqual(u.searchParams.get('subId'), 'ig_story_7');
    assert.strictEqual(u.searchParams.get('utm_source'), 'instagram');
    assert.strictEqual(u.searchParams.get('utm_medium'), 'story');
    assert.strictEqual(u.searchParams.get('utm_campaign'), 'holiday_drop');
    assert.strictEqual(u.hash, '#pricing', 'Hash fragment must be preserved');
  }

  // 4. Service resolveShortLink persists subId in Click and returns merged targetUrl + attribution
  const origFindUnique = prisma.shortLink.findUnique;
  const origUpdate = prisma.shortLink.update;
  const origClickCreate = prisma.click.create;

  let recordedClickData: Record<string, unknown> | null = null;

  try {
    (prisma.shortLink as unknown as Record<string, unknown>).findUnique = async () => ({
      id: 'sl-1',
      slug: 'promo1',
      targetUrl: 'https://shop.stormsale.io/checkout?plan=pro',
      campaignId: 'camp-123',
      affiliateWallet: 'gaff123',
      clicksCount: 4,
      campaign: { id: 'camp-123', title: 'Pro Campaign' }
    });
    (prisma.shortLink as unknown as Record<string, unknown>).update = async () => ({});
    (prisma.click as unknown as Record<string, unknown>).create = async (args: { data: Record<string, unknown> }) => {
      recordedClickData = args.data;
      return { id: 'click-1', ...args.data };
    };

    const service = new ShortLinkService();
    const resolved = await service.resolveShortLink('promo1', 'hashed-ip-1', {
      subId: 'yt_video_9',
      utm_source: 'youtube',
      utm_medium: 'video',
      utm_campaign: 'creator_push'
    });

    assert.ok(resolved, 'Resolved link must not be null');
    assert.strictEqual(resolved.clicksCount, 5);
    const resolvedUrl = new URL(resolved.targetUrl);
    assert.strictEqual(resolvedUrl.searchParams.get('plan'), 'pro');
    assert.strictEqual(resolvedUrl.searchParams.get('subId'), 'yt_video_9');
    assert.strictEqual(resolvedUrl.searchParams.get('utm_source'), 'youtube');
    assert.strictEqual(resolvedUrl.searchParams.get('utm_medium'), 'video');
    assert.strictEqual(resolvedUrl.searchParams.get('utm_campaign'), 'creator_push');
    assert.ok(recordedClickData, 'Click record must be created');
    assert.strictEqual((recordedClickData as Record<string, unknown>).subId, 'yt_video_9', 'subId must be persisted in Click');

    // 5. Controller resolveShortLink extracts query params and returns 200 with merged targetUrl
    recordedClickData = null;
    const controller = new ShortLinkController();
    const req = {
      params: { slug: 'promo1' },
      headers: { 'x-forwarded-for': '203.0.113.10' },
      socket: { remoteAddress: '127.0.0.1' },
      query: {
        subId: 'newsletter_dec',
        utm_source: 'email',
        utm_medium: 'newsletter',
        utm_campaign: 'winter_sale'
      }
    } as unknown as Request;
    const mock = createMockRes();
    await controller.resolveShortLink(req, mock.res);
    assert.strictEqual(mock.getStatus(), 200);
    const payload = mock.getBody() as { targetUrl: string; attribution: Record<string, string> };
    const ctrlUrl = new URL(payload.targetUrl);
    assert.strictEqual(ctrlUrl.searchParams.get('plan'), 'pro');
    assert.strictEqual(ctrlUrl.searchParams.get('subId'), 'newsletter_dec');
    assert.strictEqual(ctrlUrl.searchParams.get('utm_campaign'), 'winter_sale');
    assert.strictEqual(payload.attribution.utm_source, 'email');
    assert.strictEqual((recordedClickData as unknown as Record<string, unknown>).subId, 'newsletter_dec');
  } finally {
    (prisma.shortLink as unknown as Record<string, unknown>).findUnique = origFindUnique;
    (prisma.shortLink as unknown as Record<string, unknown>).update = origUpdate;
    (prisma.click as unknown as Record<string, unknown>).create = origClickCreate;
  }

  console.log('ALL SHORTLINK SUBID & UTM ATTRIBUTION TESTS PASSED (5/5)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
