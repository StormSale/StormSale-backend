import crypto from 'crypto';
import { prisma } from '../config/prisma';

export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
}

export interface AttributionParams {
  subId?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
}

const ATTRIBUTION_KEYS: Array<keyof AttributionParams> = [
  'subId',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content'
];

function extractSingleString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

export function parseAttributionParams(query: Record<string, unknown>): AttributionParams {
  const attribution: AttributionParams = {};
  const subId = extractSingleString(query.subId) ?? extractSingleString(query.sub_id);
  if (subId) {
    attribution.subId = subId;
  }
  for (const key of ATTRIBUTION_KEYS) {
    if (key === 'subId') continue;
    const val = extractSingleString(query[key]);
    if (val) {
      attribution[key] = val;
    }
  }
  return attribution;
}

export function mergeAttributionIntoUrl(targetUrl: string, attribution: AttributionParams): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return targetUrl;
  }

  for (const key of ATTRIBUTION_KEYS) {
    const value = attribution[key];
    if (value !== undefined && value.length > 0) {
      parsedUrl.searchParams.set(key, value);
    }
  }

  return parsedUrl.toString();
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

  async resolveShortLink(
    slug: string,
    ipHash?: string,
    subIdOrAttribution?: string | AttributionParams
  ) {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.toLowerCase() },
      include: { campaign: true }
    });

    if (!link) {
      return null;
    }

    const attribution: AttributionParams =
      typeof subIdOrAttribution === 'string'
        ? { subId: subIdOrAttribution.trim() || undefined }
        : (subIdOrAttribution ?? {});

    const resolvedTargetUrl = mergeAttributionIntoUrl(link.targetUrl, attribution);

    // Increment clicks count in database
    await prisma.shortLink.update({
      where: { slug: link.slug },
      data: { clicksCount: { increment: 1 } }
    });

    // Record click event with persisted subId
    if (ipHash) {
      await prisma.click.create({
        data: {
          campaignId: link.campaignId,
          affiliateWallet: link.affiliateWallet,
          ipHash,
          subId: attribution.subId || null,
        }
      });
    }

    return {
      ...link,
      targetUrl: resolvedTargetUrl,
      attribution,
      clicksCount: link.clicksCount + 1,
    };
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }
}
