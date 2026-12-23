import { createPolar, webhooks } from '@polar-sh/sdk/2026-10';
import type { AppConfig } from '../../config/env';

/** Polar API version this integration is written against (the SDK's 2026-10 surface). */
export type PolarWebhookPayload = Awaited<ReturnType<typeof webhooks.validateEvent>>;

export interface CheckoutRequest {
  /** Amount the card is charged, in US cents (the product must use a custom / pay-what-you-want price). */
  amountCents: number;
  /** Our order id, echoed back on the order so a webhook can be matched without trusting the client. */
  orderId: string;
  /** The Stellar account being credited (stored as Polar's external customer id). */
  address: string;
}

export interface CheckoutSession {
  id: string;
  url: string;
  expiresAt: Date;
}

/** The part of Polar this backend uses; tests replace `createCheckout`. */
export interface PolarGateway {
  readonly configured: boolean;
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /** Verifies the Standard Webhooks signature and parses the event. Throws PolarWebhookError subclasses. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string>): Promise<PolarWebhookPayload>;
}

export const { PolarWebhookError, PolarWebhookVerificationError, PolarWebhookUnknownTypeError } = webhooks;

export function createPolarGateway(config: AppConfig): PolarGateway {
  const { polar } = config.payments;
  const verifyWebhook = (rawBody: Buffer, headers: Record<string, string>) =>
    webhooks.validateEvent(new Uint8Array(rawBody), headers, polar.webhookSecret);

  if (!config.payments.enabled) {
    return {
      configured: false,
      async createCheckout() {
        throw new Error('Card top-ups are not configured');
      },
      verifyWebhook,
    };
  }

  const client = createPolar({ accessToken: polar.accessToken, environment: polar.environment, timeout: 20 });
  return {
    configured: true,
    async createCheckout({ amountCents, orderId, address }) {
      const checkout = await client.checkouts.create({
        products: [polar.productId],
        amount: amountCents,
        currency: 'usd',
        allow_discount_codes: false,
        external_customer_id: address,
        metadata: { stormsale_order_id: orderId, stellar_address: address },
        success_url: polar.successUrl,
      });
      return { id: checkout.id, url: checkout.url, expiresAt: new Date(checkout.expires_at) };
    },
    verifyWebhook,
  };
}
