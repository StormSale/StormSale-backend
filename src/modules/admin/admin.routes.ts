import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { currentAddress, requireAdmin } from '../../core/middleware/auth';
import { paginate, paginationSchema, param } from '../../core/http';
import { conflict, notFound } from '../../core/errors';
import { PaymentsService, publicOrder } from '../payments/payments.service';
import { publicRamp } from '../ramps/ramps.routes';
import { accountAddressSchema } from '../../stellar/address';
import { ChainUnavailableError } from '../../stellar/chain';
import { CONTRACT_ACTIONS, SERVER_ACTIONS, recordAdminAction } from './audit-log';

/**
 * Platform-admin API used by the Admin dashboard. Every route requires a
 * passkey session whose account is a platform admin (ADMIN_ADDRESSES, or the
 * contract's on-chain Admin role).
 *
 * The contract is the only authority for protocol powers (pause, roles, admin
 * transfer); those are signed in the admin's browser. This API supplies the
 * read side (overview, users, fraud flags, webhook failures) and the audit log.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const usersQuery = paginationSchema.extend({ search: z.string().trim().max(64).optional() });
const auditQuery = paginationSchema.extend({
  action: z.enum([...CONTRACT_ACTIONS, ...SERVER_ACTIONS]).optional(),
});
const auditEntrySchema = z.object({
  action: z.enum(CONTRACT_ACTIONS),
  txHash: z.string().trim().regex(/^[0-9a-f]{64}$/i, 'txHash must be a 64-character hex transaction hash'),
  target: z.string().trim().max(120).optional(),
  reason: z.string().trim().max(500).optional(),
});
const paymentsQuery = paginationSchema.extend({
  status: z
    .enum(['PENDING', 'PAID', 'FULFILLING', 'AWAITING_TRUSTLINE', 'FULFILLED', 'FAILED', 'EXPIRED', 'REFUNDED'])
    .optional(),
  address: accountAddressSchema.optional(),
});
const rampsQuery = paginationSchema.extend({
  kind: z.enum(['DEPOSIT', 'WITHDRAWAL']).optional(),
  status: z.string().trim().max(40).optional(),
  address: accountAddressSchema.optional(),
});
const retrySchema = z.object({ reason: z.string().trim().min(3).max(500) });
const cacheSchema = z.object({ address: accountAddressSchema.optional() }).default({});

export function adminRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db, config } = ctx;
  router.use(requireAdmin);

  router.get('/overview', async (_req, res) => {
    const since24h = new Date(Date.now() - DAY_MS);
    const since7d = new Date(Date.now() - 7 * DAY_MS);

    const [users, newUsers7d, campaigns, organizations, activeWebhooks, failedDeliveries24h, passkeys, flagged, paymentGroups, rampsOpen] =
      await Promise.all([
        db.user.count(),
        db.user.count({ where: { createdAt: { gte: since7d } } }),
        db.campaign.count(),
        db.organization.count(),
        db.webhookEndpoint.count({ where: { isActive: true } }),
        db.webhookDelivery.count({
          where: { isTest: false, createdAt: { gte: since24h }, OR: [{ httpStatus: { lt: 200 } }, { httpStatus: { gte: 300 } }] },
        }),
        db.passkeyCredential.count({ where: { revokedAt: null } }),
        latestFlags(ctx),
        db.paymentOrder.groupBy({ by: ['status'], _count: { _all: true } }),
        db.rampTransaction.count({
          where: { status: { notIn: ['completed', 'refunded', 'expired', 'no_market', 'too_small', 'too_large', 'error'] } },
        }),
      ]);
    const paymentsByStatus = Object.fromEntries(paymentGroups.map((g) => [g.status, g._count._all]));

    let paused: boolean | null = null;
    let rpcReachable: boolean | null = null;
    if (ctx.chain.configured) {
      try {
        paused = await ctx.chain.isPaused();
        rpcReachable = true;
      } catch (err) {
        if (!(err instanceof ChainUnavailableError)) throw err;
        rpcReachable = false;
      }
    }

    res.json({
      counts: {
        users,
        newUsers7d,
        campaigns,
        organizations,
        activeWebhooks,
        failedDeliveries24h,
        activePasskeys: passkeys,
        flaggedAffiliates: flagged.length,
        pausedAffiliates: flagged.filter((f) => f.isPaused).length,
        paymentsNeedingAttention: (paymentsByStatus.FAILED ?? 0) + (paymentsByStatus.AWAITING_TRUSTLINE ?? 0),
        openRamps: rampsOpen,
      },
      payments: {
        cardEnabled: config.payments.enabled,
        treasury: ctx.treasury.publicKey,
        byStatus: paymentsByStatus,
      },
      chain: {
        configured: ctx.chain.configured,
        network: config.stellar.network,
        contractId: config.stellar.contractId,
        rpcReachable,
        paused,
      },
      auth: {
        passkeyRpId: config.webauthn.rpId,
        envAdminCount: config.auth.adminAddresses.size,
      },
      generatedAt: new Date().toISOString(),
    });
  });

  router.get('/users', async (req, res) => {
    const { limit, cursor, search } = usersQuery.parse(req.query);
    const rows = await db.user.findMany({
      where: search ? { walletAddress: { contains: search.toUpperCase() } } : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { _count: { select: { campaigns: true } } },
    });
    const page = paginate(rows, limit);
    const addresses = page.items.map((u) => u.walletAddress);
    const keyCounts = await db.passkeyCredential.groupBy({
      by: ['address'],
      where: { address: { in: addresses }, revokedAt: null },
      _count: { _all: true },
    });
    const keysByAddress = new Map(keyCounts.map((k) => [k.address, k._count._all]));
    res.json({
      items: page.items.map((u) => ({
        id: u.id,
        walletAddress: u.walletAddress,
        workspace: u.role,
        campaigns: u._count.campaigns,
        passkeys: keysByAddress.get(u.walletAddress) ?? 0,
        isEnvAdmin: config.auth.adminAddresses.has(u.walletAddress),
        createdAt: u.createdAt,
      })),
      nextCursor: page.nextCursor,
    });
  });

  router.get('/fraud/flags', async (_req, res) => {
    res.json({ items: await latestFlags(ctx) });
  });

  router.get('/webhooks/failures', async (req, res) => {
    const { limit, cursor } = paginationSchema.parse(req.query);
    const rows = await db.webhookDelivery.findMany({
      where: { isTest: false, OR: [{ httpStatus: { lt: 200 } }, { httpStatus: { gte: 300 } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { webhook: { select: { id: true, name: true, url: true, isActive: true, ownerAddress: true, organizationId: true } } },
    });
    const page = paginate(rows, limit);
    res.json({
      items: page.items.map((d) => ({
        id: d.id,
        event: d.event,
        httpStatus: d.httpStatus,
        durationMs: d.durationMs,
        createdAt: d.createdAt,
        webhook: {
          id: d.webhook.id,
          name: d.webhook.name,
          host: safeHost(d.webhook.url),
          isActive: d.webhook.isActive,
          ownerAddress: d.webhook.ownerAddress,
          organizationId: d.webhook.organizationId,
        },
      })),
      nextCursor: page.nextCursor,
    });
  });

  router.get('/audit-log', async (req, res) => {
    const { limit, cursor, action } = auditQuery.parse(req.query);
    const rows = await db.adminAuditLog.findMany({
      where: action ? { action } : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = paginate(rows, limit);
    res.json({
      items: page.items.map((r) => ({ ...r, metadata: r.metadata ? JSON.parse(r.metadata) : null })),
      nextCursor: page.nextCursor,
    });
  });

  // Records a contract action the admin signed in the dashboard.
  router.post('/audit-log', async (req, res) => {
    const entry = auditEntrySchema.parse(req.body);
    const actor = currentAddress(req);
    const saved = await recordAdminAction(ctx, {
      actor,
      action: entry.action,
      target: entry.target,
      reason: entry.reason,
      txHash: entry.txHash.toLowerCase(),
      metadata: { source: 'dashboard' },
    });
    // Role or admin changes affect who is an admin: drop cached lookups.
    if (entry.action === 'ROLE_GRANT' || entry.action === 'ROLE_REVOKE' || entry.action === 'ADMIN_TRANSFER') {
      ctx.adminRoles.invalidate();
    }
    res.status(201).json(saved);
  });

  router.get('/payments', async (req, res) => {
    const { limit, cursor, status, address } = paymentsQuery.parse(req.query);
    const rows = await db.paymentOrder.findMany({
      where: { ...(status ? { status } : {}), ...(address ? { address } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = paginate(rows, limit);
    res.json({
      items: page.items.map((o) => ({ ...publicOrder(o), providerOrderId: o.providerOrderId, checkoutId: o.checkoutId })),
      nextCursor: page.nextCursor,
    });
  });

  // Re-runs delivery for a failed or stuck order. The treasury first looks for an
  // earlier delivery with the order's memo, so this cannot double-pay.
  router.post('/payments/:id/retry', async (req, res) => {
    const id = param(z.string().regex(/^po_[0-9a-f]{20}$/), req.params.id, 'id');
    const { reason } = retrySchema.parse(req.body);
    const order = await db.paymentOrder.findUnique({ where: { id } });
    if (!order) throw notFound('Top-up not found');
    if (!['FAILED', 'AWAITING_TRUSTLINE', 'PAID'].includes(order.status)) {
      throw conflict(`Top-up is ${order.status}; only FAILED, AWAITING_TRUSTLINE or PAID orders can be retried`);
    }
    const updated = await new PaymentsService(ctx).fulfill(id, { includeFailed: true });
    await recordAdminAction(ctx, {
      actor: currentAddress(req),
      action: 'PAYMENT_RETRY',
      target: id,
      reason,
      txHash: updated?.txHash ?? null,
      metadata: { before: order.status, after: updated?.status ?? null },
    });
    res.json(publicOrder(updated ?? order));
  });

  router.get('/ramps', async (req, res) => {
    const { limit, cursor, kind, status, address } = rampsQuery.parse(req.query);
    const rows = await db.rampTransaction.findMany({
      where: { ...(kind ? { kind } : {}), ...(status ? { status } : {}), ...(address ? { address } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = paginate(rows, limit);
    res.json({ items: page.items.map(publicRamp), nextCursor: page.nextCursor });
  });

  // Forget cached on-chain Admin lookups (e.g. right after a role change).
  router.post('/cache/invalidate', async (req, res) => {
    const { address } = cacheSchema.parse(req.body ?? {});
    ctx.adminRoles.invalidate(address);
    res.status(204).end();
  });

  return router;
}

/** Latest fraud record per affiliate that is paused or HIGH/CRITICAL risk. */
async function latestFlags(ctx: AppContext) {
  const latest = await ctx.db.fraudRecord.findMany({
    distinct: ['affiliateAddress'],
    orderBy: [{ affiliateAddress: 'asc' }, { createdAt: 'desc' }],
    take: 500,
  });
  return latest
    .filter((r) => r.isPaused || r.riskLevel === 'HIGH' || r.riskLevel === 'CRITICAL')
    .map((r) => ({
      affiliateAddress: r.affiliateAddress,
      riskLevel: r.riskLevel,
      isPaused: r.isPaused,
      isAnomaly: r.isAnomaly,
      velocityZScore: r.velocityZScore,
      reason: r.reason,
      campaignId: r.campaignId,
      updatedAt: r.updatedAt,
    }));
}

function safeHost(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return 'invalid-url';
  }
}
