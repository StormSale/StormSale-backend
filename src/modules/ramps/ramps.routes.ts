import crypto from 'crypto';
import { Router } from 'express';
import type { RampTransaction } from '@prisma/client';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { currentAddress, requireAuth } from '../../core/middleware/auth';
import { forbidden, notFound } from '../../core/errors';
import { paginate, paginationSchema, param } from '../../core/http';

/**
 * On/off-ramp history for SEP-24 anchors.
 *
 * The browser talks to the anchor directly (SEP-10 auth is signed with the
 * user's device key, and the anchor's interactive pages run in a popup). This
 * API keeps the user's ramp history and receives the anchor's status
 * callbacks (SEP-24 `on_change_callback`) on an unguessable per-ramp URL.
 */

export const SEP24_STATUSES = [
  'incomplete',
  'pending_user_transfer_start',
  'pending_user_transfer_complete',
  'pending_external',
  'pending_anchor',
  'pending_stellar',
  'pending_trust',
  'pending_user',
  'on_hold',
  'completed',
  'refunded',
  'expired',
  'no_market',
  'too_small',
  'too_large',
  'error',
] as const;
const TERMINAL = new Set(['completed', 'refunded', 'expired', 'no_market', 'too_small', 'too_large', 'error']);

const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?$/, 'Expected an anchor domain such as testanchor.stellar.org');
const assetCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, 'Invalid asset code');
const amountSchema = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,15}(\.\d{1,7})?$/, 'Invalid amount'));
const shortText = (max: number) => z.string().trim().max(max);

/** The subset of a SEP-24 transaction record this API stores. */
const sep24TransactionSchema = z
  .object({
    id: shortText(128).min(1),
    kind: z.enum(['deposit', 'withdrawal']).optional(),
    status: z.enum(SEP24_STATUSES),
    amount_in: amountSchema.nullish(),
    amount_out: amountSchema.nullish(),
    amount_fee: amountSchema.nullish(),
    quote_id: shortText(128).nullish(),
    stellar_transaction_id: shortText(128).nullish(),
    external_transaction_id: shortText(256).nullish(),
    more_info_url: z.string().trim().max(2048).url().refine((u) => u.startsWith('https://') || u.startsWith('http://localhost'), 'more_info_url must be https').nullish(),
    message: shortText(500).nullish(),
  })
  .passthrough();

const createSchema = z.object({
  anchorDomain: domainSchema,
  kind: z.enum(['DEPOSIT', 'WITHDRAWAL']),
  assetCode: assetCodeSchema,
  amount: amountSchema.optional(),
});
const updateSchema = z.object({
  anchorTxId: shortText(128).min(1).optional(),
  transaction: sep24TransactionSchema.optional(),
});
const listQuery = paginationSchema.extend({ kind: z.enum(['DEPOSIT', 'WITHDRAWAL']).optional() });
const rampIdSchema = z.string().min(1).max(64);
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid callback token');

export function publicRamp(ramp: RampTransaction) {
  const { callbackToken: _secret, ...rest } = ramp;
  void _secret;
  return { ...rest, anchorConfirmed: ramp.lastCallbackAt !== null };
}

function fieldsFrom(tx: z.infer<typeof sep24TransactionSchema>) {
  return {
    status: tx.status,
    amountIn: tx.amount_in ?? undefined,
    amountOut: tx.amount_out ?? undefined,
    amountFee: tx.amount_fee ?? undefined,
    quoteId: tx.quote_id ?? undefined,
    stellarTxId: tx.stellar_transaction_id ?? undefined,
    externalTxId: tx.external_transaction_id ?? undefined,
    moreInfoUrl: tx.more_info_url ?? undefined,
    message: tx.message ?? undefined,
    completedAt: tx.status === 'completed' ? new Date() : undefined,
  };
}

export function rampRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db, config } = ctx;

  const callbackUrl = (token: string) =>
    config.publicApiUrl ? `${config.publicApiUrl}/api/ramps/callback/${token}` : null;

  // Anchor → us. Public: the 256-bit token in the path is the credential.
  router.post('/callback/:token', async (req, res) => {
    const token = param(tokenSchema, req.params.token, 'token');
    const ramp = await db.rampTransaction.findUnique({ where: { callbackToken: token } });
    if (!ramp) throw notFound('Unknown callback');
    const body = z.object({ transaction: sep24TransactionSchema }).parse(req.body);
    const tx = body.transaction;
    if (ramp.anchorTxId && ramp.anchorTxId !== tx.id) {
      res.status(409).json({ error: 'Transaction id does not match this ramp' });
      return;
    }
    await db.rampTransaction.update({
      where: { id: ramp.id },
      data: { ...fieldsFrom(tx), anchorTxId: ramp.anchorTxId ?? tx.id, lastCallbackAt: new Date() },
    });
    res.status(204).end();
  });

  router.use(requireAuth);

  router.post('/', async (req, res) => {
    const input = createSchema.parse(req.body);
    const token = crypto.randomBytes(32).toString('base64url');
    const ramp = await db.rampTransaction.create({
      data: {
        address: currentAddress(req),
        anchorDomain: input.anchorDomain,
        kind: input.kind,
        assetCode: input.assetCode,
        amountIn: input.amount ?? null,
        callbackToken: token,
      },
    });
    res.status(201).json({ ramp: publicRamp(ramp), callbackUrl: callbackUrl(token) });
  });

  router.get('/', async (req, res) => {
    const { limit, cursor, kind } = listQuery.parse(req.query);
    const rows = await db.rampTransaction.findMany({
      where: { address: currentAddress(req), ...(kind ? { kind } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const page = paginate(rows, limit);
    res.json({ items: page.items.map(publicRamp), nextCursor: page.nextCursor });
  });

  // Browser → us: the anchor transaction id and the latest status it polled.
  router.patch('/:id', async (req, res) => {
    const id = param(rampIdSchema, req.params.id, 'id');
    const ramp = await db.rampTransaction.findUnique({ where: { id } });
    if (!ramp) throw notFound('Ramp not found');
    if (ramp.address !== currentAddress(req)) throw forbidden();
    const input = updateSchema.parse(req.body);
    const anchorTxId = input.anchorTxId ?? input.transaction?.id;
    if (ramp.anchorTxId && anchorTxId && ramp.anchorTxId !== anchorTxId) {
      res.status(409).json({ error: 'This ramp is already linked to another anchor transaction' });
      return;
    }
    // Once the anchor itself has reported, its callbacks are authoritative; and a
    // finished ramp is never reopened by a client-reported status.
    const clientMayUpdateStatus = ramp.lastCallbackAt === null && !TERMINAL.has(ramp.status);
    const updated = await db.rampTransaction.update({
      where: { id },
      data: {
        anchorTxId: ramp.anchorTxId ?? anchorTxId ?? null,
        ...(input.transaction && clientMayUpdateStatus ? fieldsFrom(input.transaction) : {}),
      },
    });
    res.json(publicRamp(updated));
  });

  return router;
}
