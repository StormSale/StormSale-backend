import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';

export type TimeseriesInterval = 'hour' | 'day' | 'month';

export interface TimeseriesBucket {
  timestamp: string;
  clicksCount: number;
  uniqueIps: number;
}

export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
}

function truncateUtc(date: Date, interval: TimeseriesInterval): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const d = date.getUTCDate();
  const h = date.getUTCHours();
  if (interval === 'month') return new Date(Date.UTC(y, m, 1, 0, 0, 0, 0));
  if (interval === 'day') return new Date(Date.UTC(y, m, d, 0, 0, 0, 0));
  return new Date(Date.UTC(y, m, d, h, 0, 0, 0));
}

function stepUtc(date: Date, interval: TimeseriesInterval): Date {
  const next = new Date(date.getTime());
  if (interval === 'month') {
    next.setUTCMonth(next.getUTCMonth() + 1);
  } else if (interval === 'day') {
    next.setUTCDate(next.getUTCDate() + 1);
  } else {
    next.setUTCHours(next.getUTCHours() + 1);
  }
  return next;
}

/**
 * Fills zero-count intervals between [from, to] so frontend charts render continuous timeseries.
 */
export function fillTimeseriesBuckets(
  rows: Array<{ bucket: Date | string; clicksCount: number | bigint; uniqueIps: number | bigint }>,
  interval: TimeseriesInterval,
  from: Date,
  to: Date
): TimeseriesBucket[] {
  const lookup = new Map<string, { clicksCount: number; uniqueIps: number }>();
  for (const row of rows) {
    const key = truncateUtc(new Date(row.bucket), interval).toISOString();
    lookup.set(key, {
      clicksCount: Number(row.clicksCount),
      uniqueIps: Number(row.uniqueIps),
    });
  }

  const start = truncateUtc(from, interval);
  const end = truncateUtc(to, interval);
  const result: TimeseriesBucket[] = [];
  let cursor = start;

  while (cursor.getTime() <= end.getTime()) {
    const iso = cursor.toISOString();
    const hit = lookup.get(iso);
    result.push({
      timestamp: iso,
      clicksCount: hit?.clicksCount ?? 0,
      uniqueIps: hit?.uniqueIps ?? 0,
    });
    cursor = stepUtc(cursor, interval);
  }

  return result;
}

export class ShortLinkService {
  async createShortLink(data: CreateShortLinkInput) {
    const slug = (data.slug && data.slug.trim().length > 0)
      ? data.slug.trim().toLowerCase()
      : crypto.randomBytes(4).toString('hex');

    const existing = await prisma.shortLink.findUnique({
      where: { slug }
    });

    if (existing) {
      throw new Error(`Custom slug '${slug}' is already in use`);
    }

    return prisma.shortLink.create({
      data: {
        slug,
        targetUrl: data.targetUrl,
        campaignId: data.campaignId,
        affiliateWallet: data.affiliateWallet.toLowerCase(),
        clicksCount: 0
      }
    });
  }

  async resolveShortLink(slug: string, ipHash?: string, subId?: string) {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.toLowerCase() },
      include: { campaign: true }
    });

    if (!link) {
      return null;
    }

    await prisma.shortLink.update({
      where: { slug: link.slug },
      data: { clicksCount: { increment: 1 } }
    });

    if (ipHash) {
      await prisma.click.create({
        data: {
          campaignId: link.campaignId,
          affiliateWallet: link.affiliateWallet,
          ipHash,
          subId: subId || null,
        }
      });
    }

    return {
      ...link,
      clicksCount: link.clicksCount + 1,
    };
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }

  async getLinkAnalyticsTimeseries(
    slug: string,
    interval: TimeseriesInterval,
    from: Date,
    to: Date
  ): Promise<TimeseriesBucket[] | null> {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.toLowerCase() },
      select: { campaignId: true, affiliateWallet: true },
    });
    if (!link) return null;

    const unit = interval === 'month' ? 'month' : interval === 'day' ? 'day' : 'hour';
    const rows = await prisma.$queryRaw<
      Array<{ bucket: Date; clicksCount: bigint; uniqueIps: bigint }>
    >(Prisma.sql`
      SELECT
        date_trunc(${unit}, "createdAt") AS bucket,
        COUNT(*)::bigint AS "clicksCount",
        COUNT(DISTINCT "ipHash")::bigint AS "uniqueIps"
      FROM "Click"
      WHERE "campaignId" = ${link.campaignId}
        AND "affiliateWallet" = ${link.affiliateWallet}
        AND "createdAt" >= ${from}
        AND "createdAt" <= ${to}
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    return fillTimeseriesBuckets(rows, interval, from, to);
  }
}
