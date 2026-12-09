import crypto from 'crypto';
import { prisma } from '../config/prisma';

export const DEFAULT_GRACE_PERIOD_HOURS = 24;

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
}

export interface SecretRotationResult {
  webhookId: string;
  secret: string;
  previousSecretActive: boolean;
  secretExpiresAt: Date;
}

export interface DualSecretCandidate {
  secret: string;
  previousSecret?: string | null;
  secretExpiresAt?: Date | null;
}

export function generateWebhookSecret(): string {
  return 'whsec_' + crypto.randomBytes(24).toString('hex');
}

export function computePayloadHmac(secret: string, timestamp: number, payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${serialized}`)
    .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function getActiveVerificationSecrets(
  endpoint: DualSecretCandidate,
  now: Date = new Date()
): string[] {
  const secrets = [endpoint.secret];
  if (
    endpoint.previousSecret &&
    endpoint.secretExpiresAt &&
    endpoint.secretExpiresAt.getTime() > now.getTime()
  ) {
    secrets.push(endpoint.previousSecret);
  }
  return secrets;
}

export function verifyDualSecretSignature(options: {
  payload: unknown;
  timestamp: number;
  signature: string;
  endpoint: DualSecretCandidate;
  now?: Date;
}): { valid: boolean; matchedKey: 'current' | 'previous' | null } {
  const now = options.now ?? new Date();
  const currentExpected = computePayloadHmac(
    options.endpoint.secret,
    options.timestamp,
    options.payload
  );
  if (timingSafeHexEqual(currentExpected, options.signature)) {
    return { valid: true, matchedKey: 'current' };
  }

  if (
    options.endpoint.previousSecret &&
    options.endpoint.secretExpiresAt &&
    options.endpoint.secretExpiresAt.getTime() > now.getTime()
  ) {
    const prevExpected = computePayloadHmac(
      options.endpoint.previousSecret,
      options.timestamp,
      options.payload
    );
    if (timingSafeHexEqual(prevExpected, options.signature)) {
      return { valid: true, matchedKey: 'previous' };
    }
  }

  return { valid: false, matchedKey: null };
}

export function computeGraceExpiry(
  gracePeriodHours: number = DEFAULT_GRACE_PERIOD_HOURS,
  now: Date = new Date()
): Date {
  if (!Number.isFinite(gracePeriodHours) || gracePeriodHours <= 0 || gracePeriodHours > 168) {
    throw new Error('gracePeriodHours must be between 1 and 168 hours');
  }
  return new Date(now.getTime() + gracePeriodHours * 3600 * 1000);
}

export class WebhookService {
  async registerWebhook(data: RegisterWebhookInput) {
    const secret = generateWebhookSecret();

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

  async rotateSecret(
    webhookId: string,
    gracePeriodHours: number = DEFAULT_GRACE_PERIOD_HOURS,
    now: Date = new Date()
  ): Promise<SecretRotationResult> {
    const webhook = await prisma.webhookEndpoint.findUnique({
      where: { id: webhookId }
    });

    if (!webhook) {
      throw new Error('Webhook endpoint not found');
    }

    const newSecret = generateWebhookSecret();
    const secretExpiresAt = computeGraceExpiry(gracePeriodHours, now);

    await prisma.webhookEndpoint.update({
      where: { id: webhook.id },
      data: {
        secret: newSecret,
        previousSecret: webhook.secret,
        secretExpiresAt
      } as Record<string, unknown>
    });

    return {
      webhookId: webhook.id,
      secret: newSecret,
      previousSecretActive: true,
      secretExpiresAt
    };
  }

  async purgeExpiredSecrets(now: Date = new Date()): Promise<{ purgedCount: number }> {
    const result = await prisma.webhookEndpoint.updateMany({
      where: {
        previousSecret: { not: null },
        secretExpiresAt: { lte: now }
      } as Record<string, unknown>,
      data: {
        previousSecret: null,
        secretExpiresAt: null
      } as Record<string, unknown>
    });

    return { purgedCount: result.count };
  }

  async sendTestPing(webhookId: string) {
    const webhook = await prisma.webhookEndpoint.findUnique({
      where: { id: webhookId }
    });

    if (!webhook) {
      throw new Error('Webhook endpoint not found');
    }

    const timestamp = Math.floor(Date.now() / 1000);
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

    const signature = computePayloadHmac(webhook.secret, timestamp, payload);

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
