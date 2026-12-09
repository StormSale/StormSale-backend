import crypto from 'crypto';
import { prisma } from '../config/prisma';

const archivedSlugs = new Set<string>();

export class ShortLinkError extends Error {
  constructor(message: string, public readonly statusCode: number) {
    super(message);
    this.name = 'ShortLinkError';
  }
}


export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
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

    if (archivedSlugs.has(link.slug)) {
      throw new ShortLinkError(`Short link '${link.slug}' has been archived`, 410);
    }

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

  async archiveShortLink(slug: string, affiliateWallet: string) {
    const normalizedSlug = slug.trim().toLowerCase();
    const link = await prisma.shortLink.findUnique({ where: { slug: normalizedSlug } });
    if (!link) {
      throw new ShortLinkError(`Short link '${normalizedSlug}' not found`, 404);
    }
    if (link.affiliateWallet.toLowerCase() !== affiliateWallet.trim().toLowerCase()) {
      throw new ShortLinkError('Forbidden: only the link owner can archive this short link', 403);
    }
    archivedSlugs.add(link.slug);
    return { ...link, archived: true, archivedAt: new Date().toISOString() };
  }

  async resetShortLinkStats(slug: string, affiliateWallet: string) {
    const normalizedSlug = slug.trim().toLowerCase();
    const link = await prisma.shortLink.findUnique({ where: { slug: normalizedSlug } });
    if (!link) {
      throw new ShortLinkError(`Short link '${normalizedSlug}' not found`, 404);
    }
    if (link.affiliateWallet.toLowerCase() !== affiliateWallet.trim().toLowerCase()) {
      throw new ShortLinkError('Forbidden: only the link owner can reset stats for this short link', 403);
    }

    const referral = typeof (prisma.referralRelation as any)?.findUnique === 'function'
      ? await prisma.referralRelation.findUnique({ where: { childAddress: link.affiliateWallet } }).catch(() => null)
      : null;
    if (referral && referral.salesCount > 0) {
      throw new ShortLinkError('Cannot reset click stats once sales have been recorded', 409);
    }

    const updated = await prisma.shortLink.update({
      where: { slug: link.slug },
      data: { clicksCount: 0 },
    });
    return { ...updated, clicksCount: 0, statsResetAt: new Date().toISOString() };
  }

  isArchived(slug: string): boolean {
    return archivedSlugs.has(slug.trim().toLowerCase());
  }
}