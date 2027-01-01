import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { conflict, notFound } from '../../core/errors';
import { httpUrlSchema, param } from '../../core/http';
import { currentAddress, requireAuth } from '../../core/middleware/auth';
import { accountAddressSchema } from '../../stellar/address';
import { CampaignsService } from '../campaigns/campaigns.service';

const createSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{3,32}$/, 'Slug must be 3-32 letters, digits, dashes or underscores')
    .transform((v) => v.toLowerCase())
    .optional(),
  targetUrl: httpUrlSchema,
  campaignId: z.string().trim().min(1), // on-chain id or internal uuid
  // Accepted for backward compatibility; must equal the signed-in wallet.
  affiliateWallet: accountAddressSchema.optional(),
});

const slugParam = z.string().regex(/^[a-zA-Z0-9_-]{3,32}$/).transform((v) => v.toLowerCase());
const subIdSchema = z.string().trim().max(64).optional();

export function shortLinkRoutes(ctx: AppContext, resolveLimiter: import('express').RequestHandler): Router {
  const router = Router();
  const { db, config } = ctx;
  const campaigns = new CampaignsService(ctx);

  /** Salted hash: lets us count unique visitors without storing IP addresses (PII). */
  const hashIp = (ip: string) => crypto.createHmac('sha256', config.ipHashSalt).update(ip).digest('hex');

  router.post('/', requireAuth, async (req, res) => {
    const caller = currentAddress(req);
    const input = createSchema.parse(req.body);
    if (input.affiliateWallet && input.affiliateWallet !== caller) {
      throw conflict('affiliateWallet must be the signed-in wallet');
    }
    const campaignId = await campaigns.resolveId(input.campaignId);
    const slug = input.slug ?? crypto.randomBytes(5).toString('hex');
    if (await db.shortLink.findUnique({ where: { slug } })) throw conflict(`Slug '${slug}' is already in use`);
    const link = await db.shortLink.create({
      data: { slug, targetUrl: input.targetUrl, campaignId, affiliateWallet: caller },
    });
    res.status(201).json(link);
  });

  router.get('/affiliate/:affiliateWallet', async (req, res) => {
    const wallet = param(accountAddressSchema, req.params.affiliateWallet, 'affiliateWallet');
    res.json(await db.shortLink.findMany({ where: { affiliateWallet: wallet }, orderBy: { createdAt: 'desc' } }));
  });

  /**
   * Resolves a slug and records the click. Returns JSON by default (for the SPA);
   * `?redirect=1` answers with a 302 to the target instead.
   */
  router.get('/:slug', resolveLimiter, async (req, res) => {
    const slug = param(slugParam, req.params.slug, 'slug');
    const subId = subIdSchema.parse(req.query.subId);
    const link = await db.shortLink.findUnique({ where: { slug } });
    if (!link) throw notFound('Short link not found');

    // req.ip honours TRUST_PROXY, so X-Forwarded-For is only used behind a configured proxy.
    const [updated] = await db.$transaction([
      db.shortLink.update({ where: { id: link.id }, data: { clicksCount: { increment: 1 } }, include: { campaign: true } }),
      db.click.create({
        data: {
          campaignId: link.campaignId,
          affiliateWallet: link.affiliateWallet,
          ipHash: hashIp(req.ip ?? 'unknown'),
          subId: subId || null,
        },
      }),
    ]);

    if (req.query.redirect === '1') {
      res.redirect(302, updated.targetUrl);
      return;
    }
    res.json(updated);
  });

  return router;
}
