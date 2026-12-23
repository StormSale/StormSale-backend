import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { currentAddress, requireAuth } from '../../core/middleware/auth';
import { forbidden, notFound, conflict } from '../../core/errors';
import { paginate, paginationSchema, param } from '../../core/http';
import { PolarWebhookError, PolarWebhookUnknownTypeError, PolarWebhookVerificationError } from './polar';
import { InvalidWebhookPayloadError, PaymentsService, publicOrder } from './payments.service';

const assetSchema = z.enum(['USDC', 'XLM']);
const quoteSchema = z.object({ usd: z.coerce.number().positive().max(1_000_000), asset: assetSchema });
const topUpSchema = quoteSchema.extend({ campaignId: z.coerce.number().int().positive().optional() });
const orderIdSchema = z.string().regex(/^po_[0-9a-f]{20}$/, 'Invalid order id');

/**
 * Card top-ups: a user buys USDC or XLM with a card through Polar; once Polar
 * confirms payment (signed webhook), the platform treasury sends the asset to
 * the user's own Stellar account. Funding a campaign escrow from there is a
 * normal passkey-signed top-up, so the contract's auth rules are unchanged.
 */
export function paymentRoutes(ctx: AppContext): Router {
  const router = Router();
  const service = new PaymentsService(ctx);
  const { config } = ctx;

  router.get('/config', (_req, res) => {
    const { enabled, minUsd, maxUsd, feeBps, assets, polar } = config.payments;
    res.json({
      card: {
        enabled: enabled && ctx.polar.configured && ctx.treasury.configured,
        provider: 'polar',
        sandbox: polar.environment === 'sandbox',
        minUsd,
        maxUsd,
        feeBps,
        assets,
      },
      network: config.stellar.network,
      usdcIssuer: config.usdcIssuer,
      anchorCallbacks: config.publicApiUrl !== null,
    });
  });

  router.post('/quote', async (req, res) => {
    const { usd, asset } = quoteSchema.parse(req.body);
    const quote = await service.quote(asset, usd);
    res.json({
      asset,
      usd: quote.usdCents / 100,
      feeBps: quote.feeBps,
      assetAmount: quote.assetAmount,
      rate: quote.rate,
      quotedAt: new Date().toISOString(),
    });
  });

  router.post('/topups', requireAuth, async (req, res) => {
    const input = topUpSchema.parse(req.body);
    const order = await service.createTopUp(currentAddress(req), input);
    res.status(201).json({ order: publicOrder(order), checkoutUrl: order.checkoutUrl });
  });

  router.get('/topups', requireAuth, async (req, res) => {
    const { limit, cursor } = paginationSchema.parse(req.query);
    const rows = await ctx.db.paymentOrder.findMany({
      where: { address: currentAddress(req) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = paginate(rows, limit);
    res.json({ items: page.items.map(publicOrder), nextCursor: page.nextCursor });
  });

  const loadOwn = async (id: string, req: Request) => {
    const order = await ctx.db.paymentOrder.findUnique({ where: { id } });
    if (!order) throw notFound('Top-up not found');
    if (order.address !== currentAddress(req) && !req.auth?.isAdmin) throw forbidden();
    return order;
  };

  router.get('/topups/:id', requireAuth, async (req, res) => {
    const order = await loadOwn(param(orderIdSchema, req.params.id, 'id'), req);
    res.json(publicOrder(order));
  });

  // After adding a USDC trustline (or activating the account), the user asks for delivery again.
  router.post('/topups/:id/retry', requireAuth, async (req, res) => {
    const order = await loadOwn(param(orderIdSchema, req.params.id, 'id'), req);
    if (order.status !== 'AWAITING_TRUSTLINE') throw conflict(`Top-up is ${order.status}; only orders awaiting a trustline can be retried`);
    const updated = await service.fulfill(order.id);
    res.json(publicOrder(updated ?? order));
  });

  return router;
}

/**
 * POST /api/payments/webhooks/polar — mounted with express.raw() before the
 * JSON parser, because the signature covers the exact bytes Polar sent.
 */
export function polarWebhookHandler(ctx: AppContext): RequestHandler {
  const service = new PaymentsService(ctx);
  return async (req, res, next) => {
    if (!ctx.config.payments.polar.webhookSecret) {
      res.status(503).json({ error: 'Card top-ups are not enabled on this server' });
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const headers = {
      'webhook-id': req.header('webhook-id') ?? '',
      'webhook-timestamp': req.header('webhook-timestamp') ?? '',
      'webhook-signature': req.header('webhook-signature') ?? '',
    };
    let event;
    try {
      event = await ctx.polar.verifyWebhook(raw, headers);
    } catch (err) {
      if (err instanceof PolarWebhookUnknownTypeError) {
        res.status(202).json({ received: true, handled: false }); // newer event type: acknowledge, ignore
        return;
      }
      if (err instanceof PolarWebhookVerificationError) {
        res.status(403).json({ error: 'Invalid webhook signature' });
        return;
      }
      if (err instanceof PolarWebhookError) {
        res.status(400).json({ error: 'Invalid webhook payload' });
        return;
      }
      return next(err);
    }
    try {
      const result = await service.handleWebhook(event);
      res.status(200).json({ received: true, ...result });
    } catch (err) {
      if (err instanceof InvalidWebhookPayloadError) {
        res.status(400).json({ error: 'Invalid webhook payload' });
        return;
      }
      next(err); // 5xx: Polar retries, and every transition is idempotent
    }
  };
}
