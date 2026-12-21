import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors';
import { param } from '../../core/http';
import { currentAddress, requireAdmin, requireAuth } from '../../core/middleware/auth';
import { accountAddressSchema } from '../../stellar/address';
import { calculateCommissionSplit } from './commission-split';

const MAX_TIER = 2;

const registerSchema = z.object({
  recruiterAddress: accountAddressSchema,
  childAddress: accountAddressSchema,
  overrideRatePercent: z.number().min(0).max(50).optional(),
  directCommissionRatePercent: z.number().min(0).max(100).optional(),
});

const splitSchema = z.object({
  saleAmountXlm: z.number().positive().max(1e12),
  totalCommissionRatePercent: z.number().positive().max(100),
  sellingAffiliateAddress: accountAddressSchema,
  recruiterAddress: accountAddressSchema.optional(),
  overrideRatePercent: z.number().min(0).max(50).optional(),
});

const recordSaleSchema = z.object({
  childAddress: accountAddressSchema,
  saleAmountXlm: z.number().positive().max(1e12),
  overrideEarnedXlm: z.number().nonnegative().max(1e12),
});

export function referralRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db } = ctx;

  /** Registers a recruiter -> child link. The caller must be one of the two parties. */
  router.post('/', requireAuth, async (req, res) => {
    const caller = currentAddress(req);
    const input = registerSchema.parse(req.body);
    const { recruiterAddress: recruiter, childAddress: child } = input;

    if (caller !== recruiter && caller !== child && !req.auth!.isAdmin) {
      throw forbidden('Only the recruiter or the recruited affiliate can register this referral');
    }
    if (recruiter === child) throw badRequest('Affiliate cannot recruit themselves');

    const existing = await db.referralRelation.findUnique({ where: { childAddress: child } });
    if (existing) throw conflict(`Sub-affiliate is already recruited by ${existing.recruiterAddress}`);

    // Walk up from the recruiter: derive the tier and reject cycles (A -> B -> A).
    const ancestors: string[] = [];
    let cursor = await db.referralRelation.findUnique({ where: { childAddress: recruiter } });
    while (cursor && ancestors.length <= MAX_TIER) {
      ancestors.push(cursor.recruiterAddress);
      cursor = await db.referralRelation.findUnique({ where: { childAddress: cursor.recruiterAddress } });
    }
    if (ancestors.includes(child)) throw badRequest('This referral would create a cycle');
    const tier = ancestors.length + 1;
    if (tier > MAX_TIER) throw badRequest(`Referral depth is limited to ${MAX_TIER} tiers`);

    const relation = await db.referralRelation.create({
      data: {
        recruiterAddress: recruiter,
        childAddress: child,
        tier,
        overrideRatePercent: input.overrideRatePercent ?? 2.0,
        directCommissionRatePercent: input.directCommissionRatePercent ?? 8.0,
        status: 'active',
      },
    });
    res.status(201).json(relation);
  });

  router.get('/recruiter/:recruiterAddress', async (req, res) => {
    const recruiter = param(accountAddressSchema, req.params.recruiterAddress, 'recruiterAddress');
    const tier1 = await db.referralRelation.findMany({ where: { recruiterAddress: recruiter }, orderBy: { createdAt: 'asc' } });
    const tier2 = tier1.length
      ? await db.referralRelation.findMany({ where: { recruiterAddress: { in: tier1.map((r) => r.childAddress) } } })
      : [];

    const all = [...tier1, ...tier2];
    res.json({
      masterAddress: recruiter,
      directRecruitsCount: tier1.length,
      secondTierRecruitsCount: tier2.length,
      totalSalesVolumeXlm: all.reduce((sum, r) => sum + r.salesVolumeXlm, 0),
      totalOverrideEarnedXlm: tier1.reduce((sum, r) => sum + r.overrideEarnedXlm, 0),
      tree: tier1.map((t1) => ({ ...t1, children: tier2.filter((t2) => t2.recruiterAddress === t1.childAddress) })),
    });
  });

  // Pure calculator; no state is changed.
  router.post('/commission-split', (req, res) => {
    res.json(calculateCommissionSplit(splitSchema.parse(req.body)));
  });

  /**
   * Records sale volume against a referral. Platform-admin only until sale
   * volume is ingested from contract `sale/logged` events (see the integration guide):
   * client-reported amounts cannot be trusted.
   */
  router.post('/record-sale', requireAdmin, async (req, res) => {
    const input = recordSaleSchema.parse(req.body);
    const relation = await db.referralRelation.findUnique({ where: { childAddress: input.childAddress } });
    if (!relation) throw notFound('Referral relation not found for child address');
    const updated = await db.referralRelation.update({
      where: { id: relation.id },
      data: {
        salesVolumeXlm: { increment: input.saleAmountXlm },
        overrideEarnedXlm: { increment: input.overrideEarnedXlm },
        salesCount: { increment: 1 },
      },
    });
    res.json(updated);
  });

  return router;
}
