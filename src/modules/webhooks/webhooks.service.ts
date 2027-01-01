import crypto from 'crypto';
import type { Prisma, WebhookEndpoint } from '@prisma/client';
import type { AppContext } from '../../core/context';
import { assertSafeTarget, UnsafeWebhookTargetError } from './url-guard';

/** Public view of an endpoint. The signing secret is never included. */
export function serializeWebhook(webhook: WebhookEndpoint) {
  return {
    id: webhook.id,
    organizationId: webhook.organizationId,
    ownerAddress: webhook.ownerAddress,
    name: webhook.name,
    description: webhook.description,
    url: webhook.url,
    events: webhook.events ? webhook.events.split(',') : [],
    isActive: webhook.isActive,
    failureCount: webhook.failureCount,
    totalDeliveries: webhook.totalDeliveries,
    createdAt: webhook.createdAt,
    updatedAt: webhook.updatedAt,
  };
}

export interface DeliveryAttempt {
  attemptNumber: number;
  timestamp: string;
  httpStatusCode: number;
  statusText: string;
  durationMs: number;
  responseBody: string;
  error?: string;
}

const MAX_RESPONSE_BODY = 2048;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Signature scheme (receivers verify it):
 *   X-StormSale-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(signingKey, `${t}.${rawBody}`)>
 * The signing key is the stored secret: the `whsec_...` value returned once at
 * registration, or — when the client registered with `secretHash` — that
 * SHA-256 hex string itself.
 */
export function signPayload(signingKey: string, timestamp: number, body: string) {
  const v1 = crypto.createHmac('sha256', signingKey).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

export class WebhookDeliveryService {
  constructor(private readonly ctx: AppContext) {}

  async deliver(
    webhook: WebhookEndpoint,
    input: { event: string; payload: Record<string, unknown>; deliveryId?: string; isTest: boolean },
  ) {
    const { config, db } = this.ctx;
    const deliveryId = input.deliveryId ?? `dlv_${crypto.randomUUID()}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      id: deliveryId,
      event: input.event,
      createdAt: new Date(timestamp * 1000).toISOString(),
      test: input.isTest,
      data: input.payload,
    });
    const signatureHeader = signPayload(webhook.secret, timestamp, body);
    const attempts: DeliveryAttempt[] = [];
    const startedAt = Date.now();

    try {
      await assertSafeTarget(webhook.url, config.webhooks.allowPrivateTargets);
    } catch (err) {
      const message = err instanceof UnsafeWebhookTargetError ? err.message : `Could not resolve webhook host: ${(err as Error).message}`;
      attempts.push({ attemptNumber: 1, timestamp: new Date().toISOString(), httpStatusCode: 0, statusText: 'Blocked', durationMs: 0, responseBody: '', error: message });
      return this.finish(webhook, input, deliveryId, signatureHeader, attempts, startedAt);
    }

    for (let attempt = 1; attempt <= config.webhooks.maxAttempts; attempt++) {
      if (attempt > 1) await sleep(config.webhooks.retryBaseMs * 2 ** (attempt - 2));
      const attemptStarted = Date.now();
      try {
        const response = await this.ctx.fetch(webhook.url, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(config.webhooks.timeoutMs),
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'StormSale-Webhooks/1.0',
            'X-StormSale-Event': input.event,
            'X-StormSale-Delivery': deliveryId,
            'X-StormSale-Signature': signatureHeader,
          },
          body,
        });
        const text = (await response.text().catch(() => '')).slice(0, MAX_RESPONSE_BODY);
        attempts.push({
          attemptNumber: attempt,
          timestamp: new Date(attemptStarted).toISOString(),
          httpStatusCode: response.status,
          statusText: response.statusText || (response.ok ? 'OK' : 'Error'),
          durationMs: Date.now() - attemptStarted,
          responseBody: text,
          ...(response.status >= 300 && response.status < 400 ? { error: 'Redirects are not followed' } : {}),
        });
        // Retry only transient failures.
        if (response.status < 500 && response.status !== 429) break;
      } catch (err) {
        attempts.push({
          attemptNumber: attempt,
          timestamp: new Date(attemptStarted).toISOString(),
          httpStatusCode: 0,
          statusText: 'Network Error',
          durationMs: Date.now() - attemptStarted,
          responseBody: '',
          error: (err as Error).name === 'TimeoutError' ? 'Destination timed out' : (err as Error).message,
        });
      }
    }
    return this.finish(webhook, input, deliveryId, signatureHeader, attempts, startedAt);
  }

  private async finish(
    webhook: WebhookEndpoint,
    input: { event: string; isTest: boolean },
    deliveryId: string,
    signatureHeader: string,
    attempts: DeliveryAttempt[],
    startedAt: number,
  ) {
    const last = attempts[attempts.length - 1];
    const ok = last.httpStatusCode >= 200 && last.httpStatusCode < 300;
    const durationMs = Date.now() - startedAt;

    await this.ctx.db.$transaction([
      this.ctx.db.webhookDelivery.create({
        data: {
          webhookId: webhook.id,
          deliveryId,
          event: input.event,
          isTest: input.isTest,
          httpStatus: last.httpStatusCode,
          durationMs,
          attempts: attempts as unknown as Prisma.InputJsonValue,
        },
      }),
      this.ctx.db.webhookEndpoint.update({
        where: { id: webhook.id },
        data: {
          totalDeliveries: { increment: 1 },
          failureCount: ok ? 0 : { increment: 1 },
          // 410 Gone: the receiver asked us to stop.
          ...(last.httpStatusCode === 410 ? { isActive: false } : {}),
        },
      }),
    ]);

    return {
      deliveryId,
      event: input.event,
      httpStatusCode: last.httpStatusCode,
      statusText: last.statusText,
      responseBody: last.responseBody,
      durationMs,
      signatureHeader,
      attempts,
      ...(ok ? {} : { error: last.error ?? `Destination responded with HTTP ${last.httpStatusCode}` }),
    };
  }
}
