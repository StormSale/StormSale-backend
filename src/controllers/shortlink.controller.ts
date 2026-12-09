import { Request, Response } from 'express';
import {
  ShortLinkForbiddenError,
  ShortLinkNotFoundError,
  ShortLinkService,
} from '../services/shortlink.service';
import { z } from 'zod';

const shortLinkService = new ShortLinkService();

const createShortLinkSchema = z.object({
  slug: z.string().regex(/^[a-zA-Z0-9_-]{3,32}$/, "Slug must be 3-32 alphanumeric characters, dashes, or underscores").optional(),
  targetUrl: z.string().url("Valid destination targetUrl is required"),
  campaignId: z.string().min(1),
  affiliateWallet: z.string().regex(/^G[A-Z2-7]{55}$/, "Invalid Stellar affiliate wallet address")
});

const updateShortLinkSchema = z.object({
  targetUrl: z.string().url("Valid destination targetUrl is required"),
  affiliateWallet: z.string().regex(/^G[A-Z2-7]{55}$/, "Invalid Stellar affiliate wallet address").optional(),
});

function extractCallerWallet(req: Request, bodyWallet?: string): string | null {
  const headerWallet = req.headers['x-affiliate-wallet'];
  if (typeof headerWallet === 'string' && headerWallet.trim().length > 0) {
    return headerWallet.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) return token;
  }
  if (bodyWallet && bodyWallet.trim().length > 0) {
    return bodyWallet.trim();
  }
  return null;
}

export class ShortLinkController {
  async createShortLink(req: Request, res: Response) {
    try {
      const parsed = createShortLinkSchema.parse(req.body);
      const link = await shortLinkService.createShortLink(parsed);
      res.status(201).json(link);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: (error as z.ZodError).issues });
        return;
      }
      res.status(400).json({ error: error.message });
    }
  }

  async resolveShortLink(req: Request, res: Response) {
    try {
      const { slug } = req.params;
      const ipHash = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
      const subId = req.query.subId as string | undefined;

      const link = await shortLinkService.resolveShortLink(slug as string, ipHash, subId);

      if (!link) {
        res.status(404).json({ error: 'Short link not found' });
        return;
      }

      res.status(200).json(link);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }

  async updateShortLink(req: Request, res: Response) {
    try {
      const { slug } = req.params;
      const parsed = updateShortLinkSchema.parse(req.body);
      const callerWallet = extractCallerWallet(req, parsed.affiliateWallet);

      if (!callerWallet) {
        res.status(401).json({ error: 'Missing affiliate wallet authentication header or token' });
        return;
      }

      const result = await shortLinkService.updateShortLinkTarget(
        slug as string,
        callerWallet,
        parsed.targetUrl
      );
      res.status(200).json(result);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: (error as z.ZodError).issues });
        return;
      }
      if (error instanceof ShortLinkNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof ShortLinkForbiddenError) {
        res.status(403).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: error.message });
    }
  }

  async getLinkEditHistory(req: Request, res: Response) {
    try {
      const { slug } = req.params;
      const history = await shortLinkService.getLinkEditHistory(slug as string);
      if (!history) {
        res.status(404).json({ error: 'Short link not found' });
        return;
      }
      res.status(200).json(history);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }

  async getAffiliateLinks(req: Request, res: Response) {
    try {
      const { affiliateWallet } = req.params;
      const links = await shortLinkService.getAffiliateLinks(affiliateWallet as string);
      res.status(200).json(links);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }
}
