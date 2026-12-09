import crypto from 'crypto';
import { prisma } from '../config/prisma';

export type DeviceType = 'MOBILE' | 'TABLET' | 'DESKTOP' | 'UNKNOWN';

export interface ClickMetadataInput {
  userAgent?: string;
  countryCode?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
}

const COUNTRY_HEADER_CANDIDATES = [
  'cf-ipcountry',
  'x-vercel-ip-country',
  'cloudfront-viewer-country',
  'x-country-code',
  'x-appengine-country',
] as const;

const INVALID_COUNTRY_SENTINELS = new Set(['XX', 'T1', 'ZZ', 'UNKNOWN']);

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

/**
 * Resolve a 2-letter ISO-3166-1 alpha-2 country code from edge/proxy headers
 * without performing any blocking external network requests.
 */
export function resolveCountryCode(
  headers?: Record<string, string | string[] | undefined>,
  explicitCountryCode?: string
): string {
  const candidates: Array<string | undefined> = [explicitCountryCode];

  if (headers) {
    const normalizedHeaders: Record<string, string | string[] | undefined> = {};
    for (const [key, val] of Object.entries(headers)) {
      normalizedHeaders[key.toLowerCase()] = val;
    }
    for (const headerName of COUNTRY_HEADER_CANDIDATES) {
      candidates.push(firstHeaderValue(normalizedHeaders[headerName]));
    }
  }

  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = raw.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(cleaned) && !INVALID_COUNTRY_SENTINELS.has(cleaned)) {
      return cleaned;
    }
  }

  return 'UNKNOWN';
}

/**
 * Classify device type from an HTTP User-Agent string without external I/O.
 */
export function detectDeviceType(userAgent?: string): DeviceType {
  if (!userAgent || userAgent.trim().length === 0) {
    return 'UNKNOWN';
  }

  const ua = userAgent.toLowerCase();

  // Check tablets before mobile because some tablet UAs include Android/iOS tokens
  if (
    /ipad|tablet|playbook|silk|kindle/.test(ua) ||
    (ua.includes('android') && !ua.includes('mobile'))
  ) {
    return 'TABLET';
  }

  if (
    /mobi|iphone|ipod|blackberry|iemobile|opera mini|windows phone|webos|android/.test(ua)
  ) {
    return 'MOBILE';
  }

  if (
    /windows nt|macintosh|mac os x|x11|linux x86_64|cros|ubuntu|fedora|debian/.test(ua)
  ) {
    return 'DESKTOP';
  }

  return 'UNKNOWN';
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
    subId?: string,
    metadata?: ClickMetadataInput
  ) {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.toLowerCase() },
      include: { campaign: true }
    });

    if (!link) {
      return null;
    }

    // Increment clicks count in database
    await prisma.shortLink.update({
      where: { slug: link.slug },
      data: { clicksCount: { increment: 1 } }
    });

    const countryCode = resolveCountryCode(metadata?.headers, metadata?.countryCode);
    const deviceType = detectDeviceType(metadata?.userAgent);

    // Record click event
    if (ipHash) {
      await prisma.click.create({
        data: {
          campaignId: link.campaignId,
          affiliateWallet: link.affiliateWallet,
          ipHash,
          subId: subId || null,
          countryCode,
          deviceType,
        }
      });
    }

    return {
      ...link,
      clicksCount: link.clicksCount + 1,
      countryCode,
      deviceType,
    };
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }
}
