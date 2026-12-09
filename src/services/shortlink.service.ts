import crypto from 'crypto';
import QRCode from 'qrcode';
import { prisma } from '../config/prisma';

export interface CreateShortLinkInput {
  slug?: string;
  targetUrl: string;
  campaignId: string;
  affiliateWallet: string;
}

export interface GenerateQrOptions {
  format: 'png' | 'svg';
  size: number;
  darkColor: string;
  lightColor: string;
  baseUrl?: string;
}

export interface GeneratedQrResult {
  contentType: 'image/png' | 'image/svg+xml';
  body: Buffer | string;
  trackedUrl: string;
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

  async generateShortLinkQr(slug: string, options: GenerateQrOptions): Promise<GeneratedQrResult | null> {
    const link = await prisma.shortLink.findUnique({
      where: { slug: slug.trim().toLowerCase() },
    });

    if (!link) {
      return null;
    }

    const origin = (options.baseUrl || process.env.PUBLIC_BASE_URL || 'https://stormsale.io').replace(/\/+$/, '');
    const trackedUrl = `${origin}/api/links/${link.slug}`;

    const qrOpts = {
      errorCorrectionLevel: 'H' as const,
      width: options.size,
      margin: 2,
      color: {
        dark: options.darkColor,
        light: options.lightColor,
      },
    };

    if (options.format === 'svg') {
      const svgString = await QRCode.toString(trackedUrl, {
        ...qrOpts,
        type: 'svg',
      });
      return {
        contentType: 'image/svg+xml',
        body: svgString,
        trackedUrl,
      };
    }

    const pngBuffer = await QRCode.toBuffer(trackedUrl, {
      ...qrOpts,
      type: 'png',
    });
    return {
      contentType: 'image/png',
      body: pngBuffer,
      trackedUrl,
    };
  }

  async getAffiliateLinks(affiliateWallet: string) {
    return prisma.shortLink.findMany({
      where: { affiliateWallet: affiliateWallet.toLowerCase() }
    });
  }
}
