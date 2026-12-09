import crypto from 'crypto';
import { prisma } from '../config/prisma';

export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
  expiresAt?: Date | string | null;
  fallbackUrl?: string | null;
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

    const parsedExpiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
    if (parsedExpiresAt && Number.isNaN(parsedExpiresAt.getTime())) {
      throw new Error('Invalid expiresAt timestamp');
    }

    return prisma.shortLink.create({
      data: {
        slug,
        targetUrl: data.targetUrl,
        campaignId: data.campaignId,
        affiliateWallet: data.affiliateWallet.toLowerCase(),
        clicksCount: 0,
        expiresAt: parsedExpiresAt,
        fallbackUrl: data.fallbackUrl ?? null,
      }
    });
  }

  async resolveShortLink(slug: string, ipHash?: string, subId?: string, now: Date = new Date()) {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.toLowerCase() },
      include: { campaign: true }
    });

    if (!link) {
      return null;
    }

    const isExpiredRedirect = Boolean(
      link.expiresAt && now.getTime() > new Date(link.expiresAt).getTime()
    );

    const resolvedTargetUrl = isExpiredRedirect
      ? (link.fallbackUrl || `/campaigns/${link.campaignId}`)
      : link.targetUrl;

    // Increment clicks count in database
    await prisma.shortLink.update({
      where: { slug: link.slug },
      data: { clicksCount: { increment: 1 } }
    });

    // Record click event
    if (ipHash) {
      await prisma.click.create({
        data: {
          campaignId: link.campaignId,
          affiliateWallet: link.affiliateWallet,
          ipHash,
          subId: subId || null,
          isExpiredRedirect,
        }
      });
    }

    return {
      ...link,
      targetUrl: resolvedTargetUrl,
      originalTargetUrl: link.targetUrl,
      isExpiredRedirect,
      clicksCount: link.clicksCount + 1,
    };
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }
}
