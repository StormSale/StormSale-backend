import crypto from 'crypto';
import type { PaymentOrder } from '@prisma/client';
import { z } from 'zod';
import type { PaymentAsset } from '../../config/env';
import type { AppContext } from '../../core/context';
import { HttpError } from '../../core/errors';
import { TreasuryUnavailableError } from '../../stellar/treasury';
import { recordAdminAction } from '../admin/audit-log';
import type { PolarWebhookPayload } from './polar';

const STROOPS = 10_000_000n;
/** XLM sent to an account that does not exist yet must cover the base reserve. */
const MIN_CREATE_ACCOUNT_STROOPS = 1n * STROOPS;
/** A FULFILLING claim older than this is treated as abandoned (process died mid-delivery). */
const STALE_CLAIM_MS = 5 * 60 * 1000;

export const formatStroops = (stroops: bigint) => {
  const whole = stroops / STROOPS;
  const frac = (stroops % STROOPS).toString().padStart(7, '0');
  return `${whole}.${frac}`;
};
export const parseStroops = (amount: string) => {
  const [whole, frac = ''] = amount.split('.');
  return BigInt(whole) * STROOPS + BigInt((frac + '0000000').slice(0, 7));
};

/**
 * Asset delivered for a card charge: usd × rate, minus the platform fee, rounded
 * down to the stroop. Integer maths only, so quotes and deliveries always agree.
 */
export function computeDelivery(usdCents: number, assetPerUsd: number, feeBps: number) {
  const rateStroops = BigInt(Math.floor(assetPerUsd * 1e7));
  const stroops = (BigInt(usdCents) * rateStroops * BigInt(10_000 - feeBps)) / (100n * 10_000n);
  return { stroops, assetAmount: formatStroops(stroops), rate: formatStroops(rateStroops) };
}

/**
 * The SDK verifies the signature and the event type but does not validate the
 * payload, so the fields fulfilment depends on are checked here.
 */
const orderEventData = z.object({
  id: z.string().min(1),
  paid: z.boolean(),
  currency: z.string().min(1),
  net_amount: z.number().int().nonnegative(),
  checkout_id: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});
const checkoutEventData = z.object({ id: z.string().min(1), status: z.string().optional() });
export class InvalidWebhookPayloadError extends Error {}
const parseData = <T>(schema: z.ZodType<T>, data: unknown): T => {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new InvalidWebhookPayloadError(parsed.error.issues[0]?.message ?? 'invalid payload');
  return parsed.data;
};

const serviceUnavailable = (message: string) => new HttpError(503, message, undefined, 'PAYMENTS_UNAVAILABLE');

export function publicOrder(order: PaymentOrder) {
  return {
    id: order.id,
    address: order.address,
    campaignId: order.campaignId,
    asset: order.asset,
    usd: order.usdCents / 100,
    assetAmount: order.assetAmount,
    rate: order.rate,
    feeBps: order.feeBps,
    status: order.status,
    checkoutUrl: order.status === 'PENDING' ? order.checkoutUrl : null,
    txHash: order.txHash,
    failureReason: order.failureReason,
    expiresAt: order.expiresAt,
    paidAt: order.paidAt,
    fulfilledAt: order.fulfilledAt,
    createdAt: order.createdAt,
  };
}

export class PaymentsService {
  constructor(private readonly ctx: AppContext) {}

  private get settings() {
    return this.ctx.config.payments;
  }

  private assertEnabled() {
    if (!this.settings.enabled || !this.ctx.polar.configured || !this.ctx.treasury.configured) {
      throw serviceUnavailable('Card top-ups are not enabled on this server');
    }
  }

  async quote(asset: PaymentAsset, usd: number) {
    this.assertEnabled();
    const { minUsd, maxUsd, feeBps } = this.settings;
    if (usd < minUsd || usd > maxUsd) {
      throw new HttpError(400, `Amount must be between $${minUsd} and $${maxUsd}`);
    }
    const usdCents = Math.round(usd * 100);
    let assetPerUsd: number;
    try {
      assetPerUsd = await this.ctx.treasury.assetPerUsd(asset);
    } catch (err) {
      if (err instanceof TreasuryUnavailableError) throw serviceUnavailable(err.message);
      throw err;
    }
    const delivery = computeDelivery(usdCents, assetPerUsd, feeBps);
    if (delivery.stroops <= 0n) throw new HttpError(400, 'Amount is too small to deliver');
    return { asset, usdCents, feeBps, ...delivery };
  }

  async createTopUp(address: string, input: { usd: number; asset: PaymentAsset; campaignId?: number }) {
    const quote = await this.quote(input.asset, input.usd);
    const id = `po_${crypto.randomBytes(10).toString('hex')}`; // 23 chars: fits a 28-byte text memo
    let checkout;
    try {
      checkout = await this.ctx.polar.createCheckout({ amountCents: quote.usdCents, orderId: id, address });
    } catch (err) {
      console.error('[payments] Polar checkout failed:', err instanceof Error ? err.message : err);
      throw new HttpError(502, 'The card payment provider is unavailable; try again shortly');
    }
    return this.ctx.db.paymentOrder.create({
      data: {
        id,
        address,
        campaignId: input.campaignId ?? null,
        asset: input.asset,
        usdCents: quote.usdCents,
        assetAmount: quote.assetAmount,
        rate: quote.rate,
        feeBps: quote.feeBps,
        checkoutId: checkout.id,
        checkoutUrl: checkout.url,
        memo: id,
        expiresAt: checkout.expiresAt,
      },
    });
  }

  /** Applies one verified Polar webhook. Safe to receive the same event many times. */
  async handleWebhook(event: PolarWebhookPayload): Promise<{ handled: boolean; orderId?: string }> {
    const { db } = this.ctx;
    switch (event.type) {
      case 'order.paid': {
        const data = parseData(orderEventData, event.data);
        const order = await this.findOrder(data.checkout_id ?? null, data.metadata);
        if (!order) return { handled: false };
        const amountOk = data.paid && data.currency.toLowerCase() === 'usd' && data.net_amount >= order.usdCents;
        if (!amountOk) {
          await db.paymentOrder.updateMany({
            where: { id: order.id, status: { in: ['PENDING', 'EXPIRED'] } },
            data: {
              status: 'FAILED',
              providerOrderId: data.id,
              failureReason: `Paid amount ${data.net_amount} ${data.currency} does not cover ${order.usdCents} usd`,
            },
          });
          return { handled: true, orderId: order.id };
        }
        await db.paymentOrder.updateMany({
          where: { id: order.id, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'PAID', paidAt: new Date(), providerOrderId: data.id },
        });
        await this.fulfill(order.id);
        return { handled: true, orderId: order.id };
      }
      case 'order.refunded': {
        const data = parseData(orderEventData, event.data);
        const order = await this.findOrder(data.checkout_id ?? null, data.metadata);
        if (!order) return { handled: false };
        const { count } = await db.paymentOrder.updateMany({
          where: { id: order.id, status: { in: ['PENDING', 'PAID', 'AWAITING_TRUSTLINE', 'FAILED', 'EXPIRED'] } },
          data: { status: 'REFUNDED' },
        });
        if (count === 0 && order.status === 'FULFILLED') {
          // The asset already left the treasury: flag it for an admin instead of guessing.
          await recordAdminAction(this.ctx, {
            actor: 'system:polar',
            action: 'PAYMENT_REFUNDED_AFTER_DELIVERY',
            target: order.id,
            txHash: order.txHash,
            reason: `Card payment refunded after ${order.assetAmount} ${order.asset} was delivered to ${order.address}`,
          });
        }
        return { handled: true, orderId: order.id };
      }
      case 'checkout.expired':
      case 'checkout.updated': {
        const data = parseData(checkoutEventData, event.data);
        if (event.type === 'checkout.updated' && data.status !== 'expired') return { handled: false };
        const { count } = await db.paymentOrder.updateMany({
          where: { checkoutId: data.id, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        return { handled: count > 0 };
      }
      default:
        return { handled: false };
    }
  }

  private async findOrder(checkoutId: string | null, metadata: Record<string, unknown> | null | undefined) {
    if (checkoutId) {
      const byCheckout = await this.ctx.db.paymentOrder.findUnique({ where: { checkoutId } });
      if (byCheckout) return byCheckout;
    }
    const orderId = metadata?.stormsale_order_id;
    return typeof orderId === 'string' ? this.ctx.db.paymentOrder.findUnique({ where: { id: orderId } }) : null;
  }

  /**
   * Delivers a paid order. Only one caller can hold the FULFILLING claim, and an
   * earlier delivery with the same memo is detected first, so a retry after a
   * crash or timeout never pays twice.
   */
  async fulfill(orderId: string, opts: { includeFailed?: boolean } = {}): Promise<PaymentOrder | null> {
    const { db, treasury } = this.ctx;
    const claimable = opts.includeFailed
      ? (['PAID', 'AWAITING_TRUSTLINE', 'FAILED'] as const)
      : (['PAID', 'AWAITING_TRUSTLINE'] as const);
    const { count } = await db.paymentOrder.updateMany({
      where: { id: orderId, status: { in: [...claimable] } },
      data: { status: 'FULFILLING', failureReason: null },
    });
    if (count === 0) return db.paymentOrder.findUnique({ where: { id: orderId } });
    const order = await db.paymentOrder.findUniqueOrThrow({ where: { id: orderId } });
    const asset = order.asset as PaymentAsset;

    const finish = (data: Partial<PaymentOrder>) =>
      db.paymentOrder.update({ where: { id: orderId }, data });

    try {
      const earlier = await treasury.findDeliveryByMemo(order.memo);
      if (earlier) return finish({ status: 'FULFILLED', txHash: earlier, fulfilledAt: new Date() });

      const receive = await treasury.receiveStatus(order.address, asset);
      const stroops = parseStroops(order.assetAmount);
      if (receive === 'needs_trustline' || (receive === 'no_account' && asset === 'USDC')) {
        return finish({
          status: 'AWAITING_TRUSTLINE',
          failureReason:
            receive === 'no_account'
              ? 'The account is not activated yet. Activate it and add USDC, then retry.'
              : 'The account cannot hold USDC yet. Add the USDC trustline, then retry.',
        });
      }
      if (receive === 'no_account' && stroops < MIN_CREATE_ACCOUNT_STROOPS) {
        return finish({
          status: 'AWAITING_TRUSTLINE',
          failureReason: 'The account is not activated and this amount is below the 1 XLM reserve.',
        });
      }
      const txHash = await treasury.deliver(order.address, asset, order.assetAmount, order.memo, receive === 'no_account');
      return finish({ status: 'FULFILLED', txHash, fulfilledAt: new Date() });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[payments] delivery of ${orderId} failed:`, message);
      return finish({ status: 'FAILED', failureReason: `Delivery failed: ${message}`.slice(0, 500) });
    }
  }

  /** Background recovery: deliver PAID orders and reclaim abandoned FULFILLING claims. */
  async sweep() {
    const { db } = this.ctx;
    await db.paymentOrder.updateMany({
      where: { status: 'FULFILLING', updatedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } },
      data: { status: 'PAID' },
    });
    const due = await db.paymentOrder.findMany({ where: { status: 'PAID' }, select: { id: true }, take: 20 });
    for (const { id } of due) await this.fulfill(id);
    await db.paymentOrder.updateMany({
      where: { status: 'PENDING', expiresAt: { lt: new Date() } },
      data: { status: 'EXPIRED' },
    });
    return due.length;
  }
}
