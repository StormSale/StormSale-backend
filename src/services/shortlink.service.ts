import crypto from 'crypto';
import { prisma } from '../config/prisma';
import { isBotUserAgent } from '../utils/botDetector';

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

  async resolveShortLink(slug: string, ipHash?: string, subId?: string, userAgent?: string) {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.toLowerCase() },
      include: { campaign: true }
    });

    if (!link) {
      return null;
    }

    const isBot = isBotUserAgent(userAgent);

    // Exclude bot traffic from billable click counts while preserving redirect behavior
    let clicksCount = link.clicksCount;
    if (!isBot) {
      await prisma.shortLink.update({
        where: { slug: link.slug },
        data: { clicksCount: { increment: 1 } }
      });
      clicksCount = link.clicksCount + 1;
    }

    // Record click event with bot classification for analytics filtering
    if (ipHash) {
      await prisma.click.create({
        data: {
          campaignId: link.campaignId,
          affiliateWallet: link.affiliateWallet,
          ipHash,
          subId: subId || null,
          isBot,
        }
      });
    }

    return {
      ...link,
      clicksCount,
      isBot,
    };
  }

  async getBillableClicks(campaignId: string, affiliateWallet?: string) {
    return prisma.click.findMany({
      where: {
        campaignId,
        ...(affiliateWallet ? { affiliateWallet: affiliateWallet.toLowerCase() } : {}),
        isBot: false,
      }
    });
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }
}
