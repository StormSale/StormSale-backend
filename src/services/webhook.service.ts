import crypto from 'crypto';
import { prisma } from '../config/prisma';

export type WebhookDeliveryStatus = 'retrying' | 'delivered' | 'failed';

// 5 retry intervals: 1m, 5m, 30m, 2h, 8h
export const WEBHOOK_RETRY_DELAYS_SECONDS = [
  60,
  300,
  1800,
  7200,
  28800
] as const;

export const MAX_WEBHOOK_RETRY_ATTEMPTS = WEBHOOK_RETRY_DELAYS_SECONDS.length;

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
}

export interface RetryDecision {
  attemptCount: number;
  maxAttempts: number;
  status: WebhookDeliveryStatus;
  httpStatus?: number;
  lastError?: string | null;
  nextRetryAt: Date | null;
  deliveredAt: Date | null;
}

export function isSuccessfulHttpStatus(statusCode?: number | null): boolean {
  return typeof statusCode === 'number' && statusCode >= 200 && statusCode < 300;
}

export function getRetryDelaySeconds(
  failedAttemptNumber: number,
  scheduleSeconds: readonly number[] = WEBHOOK_RETRY_DELAYS_SECONDS
): number | null {
  if (!Number.isInteger(failedAttemptNumber) || failedAttemptNumber < 1) {
    return null;
  }
  const idx = failedAttemptNumber - 1;
  if (idx >= scheduleSeconds.length) {
    return null;
  }
  return scheduleSeconds[idx];
}

export function evaluateDeliveryAttempt(options: {
  previousAttempts: number;
  httpStatus?: number;
  errorMessage?: string;
  now?: Date;
  scheduleSeconds?: readonly number[];
}): RetryDecision {
  const schedule = options.scheduleSeconds ?? WEBHOOK_RETRY_DELAYS_SECONDS;
  const maxAttempts = schedule.length;
  const attemptCount = options.previousAttempts + 1;
  const now = options.now ?? new Date();

  if (isSuccessfulHttpStatus(options.httpStatus)) {
    return {
      attemptCount,
      maxAttempts,
      status: 'delivered',
      httpStatus: options.httpStatus,
      lastError: null,
      nextRetryAt: null,
      deliveredAt: now
    };
  }

  const lastError =
    options.errorMessage ??
    (options.httpStatus !== undefined
      ? `Endpoint responded with HTTP ${options.httpStatus}`
      : 'Network delivery failure');

  if (attemptCount >= maxAttempts) {
    return {
      attemptCount,
      maxAttempts,
      status: 'failed',
      httpStatus: options.httpStatus,
      lastError,
      nextRetryAt: null,
      deliveredAt: null
    };
  }

  const delaySeconds = getRetryDelaySeconds(attemptCount, schedule);
  const nextRetryAt =
    delaySeconds !== null ? new Date(now.getTime() + delaySeconds * 1000) : null;

  return {
    attemptCount,
    maxAttempts,
    status: nextRetryAt ? 'retrying' : 'failed',
    httpStatus: options.httpStatus,
    lastError,
    nextRetryAt,
    deliveredAt: null
  };
}

export class WebhookService {
  async registerWebhook(data: RegisterWebhookInput) {
    const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');

    return prisma.webhookEndpoint.create({
      data: {
        organizationId: data.organizationId,
        name: data.name,
        url: data.url,
        secret,
        events: data.events.join(','),
        isActive: true
      }
    });
  }

  async getOrganizationWebhooks(organizationId: string) {
    return prisma.webhookEndpoint.findMany({
      where: { organizationId }
    });
  }

  computeNextRetry(
    previousAttempts: number,
    httpStatus?: number,
    errorMessage?: string,
    now: Date = new Date()
  ): RetryDecision {
    return evaluateDeliveryAttempt({
      previousAttempts,
      httpStatus,
      errorMessage,
      now
    });
  }

  async sendTestPing(webhookId: string) {
    const webhook = await prisma.webhookEndpoint.findUnique({
      where: { id: webhookId }
    });

    if (!webhook) {
      throw new Error('Webhook endpoint not found');
    }

    const timestamp = Date.now();
    const payload = {
      event: 'ping.test',
      webhookId: webhook.id,
      timestamp,
      data: {
        message: 'StormSale webhook endpoint verification ping',
        organizationId: webhook.organizationId,
        activeEvents: webhook.events.split(',')
      }
    };

    const signature = crypto
      .createHmac('sha256', webhook.secret)
      .update(JSON.stringify(payload))
      .digest('hex');

    await prisma.webhookEndpoint.update({
      where: { id: webhook.id },
      data: { totalDeliveries: { increment: 1 } }
    });

    return {
      status: 'delivered',
      endpointUrl: webhook.url,
      signatureHeader: `t=${timestamp},v1=${signature}`,
      payload
    };
  }
}
