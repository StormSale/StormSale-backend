import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { notFound } from '../../core/errors';
import { param } from '../../core/http';
import { accountAddressSchema } from '../../stellar/address';
import { ChainUnavailableError } from '../../stellar/chain';
import { serializeCampaign } from '../campaigns/campaigns.service';

/**
 * `role` is the workspace the user last chose in the UI (a preference). It grants
 * no privileges: what a wallet may do is enforced by the contract's on-chain
 * roles (see `onChainRole`) and by wallet-signed sessions on protected routes.
 */
const workspaceRole = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.enum(['ADVERTISER', 'AFFILIATE', 'AUDITOR']));

const registerSchema = z.object({
  walletAddress: accountAddressSchema,
  role: workspaceRole.optional(),
});

export function userRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db } = ctx;

  // Called by the frontend on wallet connect and on workspace switch.
  router.post('/', async (req, res) => {
    const { walletAddress, role } = registerSchema.parse(req.body);
    const user = await db.user.upsert({
      where: { walletAddress },
      create: { walletAddress, role: role ?? 'AFFILIATE' },
      update: role ? { role } : {},
    });
    res.status(200).json(user);
  });

  router.get('/:walletAddress', async (req, res) => {
    const walletAddress = param(accountAddressSchema, req.params.walletAddress, 'walletAddress');
    const user = await db.user.findUnique({
      where: { walletAddress },
      include: { campaigns: { orderBy: { createdAt: 'desc' }, include: { advertiser: true } } },
    });
    if (!user) throw notFound('User not found');

    let onChainRole: string | null = null;
    if (ctx.chain.configured) {
      try {
        onChainRole = await ctx.chain.getRole(walletAddress);
      } catch (err) {
        if (!(err instanceof ChainUnavailableError)) throw err;
      }
    }
    res.json({ ...user, campaigns: user.campaigns.map(serializeCampaign), onChainRole });
  });

  return router;
}
