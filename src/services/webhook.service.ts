import crypto from 'crypto';
import { prisma } from '../config/prisma';

export const WEBHOOK_SIGNATURE_HEADER = 'StormSale-Signature';
export const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300;

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
}

export interface SignedWebhookHeader {
  headerName: typeof WEBHOOK_SIGNATURE_HEADER;
  headerValue: string;
  timestamp: number;
  signature: string;
}

export interface ParsedSignatureHeader {
  timestamp: number;
  signatures: string[];
}

export interface VerifySignatureOptions {
  payload: unknown;
  header: string;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}

export interface VerifySignatureResult {
  valid: boolean;
  timestamp?: number;
  reason?: string;
}

export function serializeWebhookPayload(payload: unknown): string {
  return typeof payload === 'string' ? payload : JSON.stringify(payload);
}

export function computeWebhookSignature(
  secret: string,
  timestamp: number,
  payload: unknown
): string {
  const serialized = serializeWebhookPayload(payload);
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${serialized}`)
    .digest('hex');
}

export function buildSignatureHeader(
  secret: string,
  payload: unknown,
  timestampSeconds: number = Math.floor(Date.now() / 1000)
): SignedWebhookHeader {
  const signature = computeWebhookSignature(secret, timestampSeconds, payload);
  return {
    headerName: WEBHOOK_SIGNATURE_HEADER,
    headerValue: `t=${timestampSeconds},v1=${signature}`,
    timestamp: timestampSeconds,
    signature
  };
}

export function parseSignatureHeader(header: string): ParsedSignatureHeader | null {
  if (!header || typeof header !== 'string') {
    return null;
  }

  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of header.split(',')) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (!value) continue;

    if (key === 't') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return null;
      }
      timestamp = parsed;
    } else if (key === 'v1') {
      signatures.push(value);
    }
  }

  if (timestamp === null || signatures.length === 0) {
    return null;
  }

  return { timestamp, signatures };
}

export function timingSafeHexEqual(expectedHex: string, actualHex: string): boolean {
  if (expectedHex.length !== actualHex.length || expectedHex.length % 2 !== 0) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  if (expectedBuf.length !== actualBuf.length || expectedBuf.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function verifyWebhookSignature(
  options: VerifySignatureOptions
): VerifySignatureResult {
  const parsed = parseSignatureHeader(options.header);
  if (!parsed) {
    return { valid: false, reason: 'Malformed StormSale-Signature header' };
  }

  const tolerance = options.toleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (tolerance >= 0 && Math.abs(nowSeconds - parsed.timestamp) > tolerance) {
    return {
      valid: false,
      timestamp: parsed.timestamp,
      reason: 'Webhook timestamp outside allowed tolerance window'
    };
  }

  const expected = computeWebhookSignature(
    options.secret,
    parsed.timestamp,
    options.payload
  );

  const matched = parsed.signatures.some((candidate) =>
    timingSafeHexEqual(expected, candidate)
  );

  if (!matched) {
    return {
      valid: false,
      timestamp: parsed.timestamp,
      reason: 'Webhook signature mismatch'
    };
  }

  return { valid: true, timestamp: parsed.timestamp };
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

    const signed = buildSignatureHeader(webhook.secret, payload, timestamp);

    await prisma.webhookEndpoint.update({
      where: { id: webhook.id },
      data: { totalDeliveries: { increment: 1 } }
    });

    return {
      status: 'delivered',
      endpointUrl: webhook.url,
      headers: {
        [signed.headerName]: signed.headerValue
      },
      signatureHeader: signed.headerValue,
      payload
    };
  }
}
