import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { paginate, paginationSchema, httpUrlSchema } from '../../core/http';
import { currentAddress, requireAuth } from '../../core/middleware/auth';
import { accountAddressSchema } from '../../stellar/address';
import { CampaignsService } from './campaigns.service';

/** Matches what the frontend posts after `create_campaign` confirms (StormSale/src/lib/api.ts). */
const upsertSchema = z.object({
  campaignId: z.coerce.number().int().positive().max(0xffffffff),
  txHash: z.string().trim().regex(/^[0-9a-fA-F]{64}$/, 'txHash must be a 64-character hex transaction hash').transform((v) => v.toLowerCase()),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional(),
  productUrl: httpUrlSchema.optional(),
  brand: z.string().trim().max(80).optional(),
  advertiserAddress: accountAddressSchema.optional(),
  organizationId: z.string().uuid().optional(),
});

const listSchema = paginationSchema.extend({
  audience: z.enum(['B2B', 'B2C']).optional(),
  organizationId: z.string().uuid().optional(),
  advertiser: accountAddressSchema.optional(),
});

export function campaignRoutes(ctx: AppContext): Router {
  const router = Router();
  const service = new CampaignsService(ctx);

  router.post('/', requireAuth, async (req, res) => {
    const input = upsertSchema.parse(req.body);
    const result = await service.upsertMetadata(currentAddress(req), input);
    res.status(result.created ? 201 : 200).json({ ...result.campaign, verifiedOnChain: result.verifiedOnChain });
  });

  router.get('/', async (req, res) => {
    const query = listSchema.parse(req.query);
    const rows = await service.list(query);
    res.json(paginate(rows, query.limit));
  });

  // Accepts the on-chain campaign id (e.g. /api/campaigns/7) or the internal uuid.
  router.get('/:id', async (req, res) => {
    res.json(await service.get(String(req.params.id)));
  });

  return router;
}
