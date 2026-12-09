import crypto from 'crypto';
import { prisma } from '../config/prisma';

export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
}

export class ShortLinkNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(slug: string) {
    super(`Short link '${slug}' not found`);
    this.name = 'ShortLinkNotFoundError';
  }
}

export class ShortLinkForbiddenError extends Error {
  readonly statusCode = 403;
  constructor() {
    super('Only the affiliate owner can edit this short link');
    this.name = 'ShortLinkForbiddenError';
  }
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

  async updateShortLinkTarget(slug: string, callerWallet: string, newTargetUrl: string) {
    const normalizedSlug = slug.trim().toLowerCase();
    const link = await prisma.shortLink.findUnique({
      where: { slug: normalizedSlug },
    });

    if (!link) {
      throw new ShortLinkNotFoundError(normalizedSlug);
    }

    if (link.affiliateWallet.toLowerCase() !== callerWallet.trim().toLowerCase()) {
      throw new ShortLinkForbiddenError();
    }

    const previousUrl = link.targetUrl;
    const updatedLink = await prisma.shortLink.update({
      where: { slug: link.slug },
      data: { targetUrl: newTargetUrl },
    });

    const historyEntry = await prisma.linkEditHistory.create({
      data: {
        shortLinkId: link.id,
        previousUrl,
        newUrl: newTargetUrl,
        editedBy: callerWallet.trim().toLowerCase(),
      },
    });

    return { link: updatedLink, historyEntry };
  }

  async getLinkEditHistory(slug: string) {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.trim().toLowerCase() },
    });
    if (!link) {
      return null;
    }
    return prisma.linkEditHistory.findMany({
      where: { shortLinkId: link.id },
      orderBy: { editedAt: 'desc' },
    });
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }
}
