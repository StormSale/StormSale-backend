import crypto from 'crypto';
import { prisma } from '../config/prisma';

const HEADER_NAME_REGEX = /^[A-Za-z0-9-]+$/;
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'stormsale-signature'
]);

export interface EncryptedHeaderValue {
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

export type EncryptedHeadersMap = Record<string, EncryptedHeaderValue>;

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
  customHeaders?: Record<string, string>;
}

export function deriveEncryptionKey(rawSecret?: string): Buffer {
  const source =
    rawSecret ||
    process.env.WEBHOOK_HEADERS_ENCRYPTION_KEY ||
    'stormsale-dev-webhook-headers-key';
  return crypto.createHash('sha256').update(source).digest();
}

export function validateCustomHeaders(input: unknown): Record<string, string> {
  if (input === undefined || input === null) {
    return {};
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('customHeaders must be a JSON object mapping header names to strings');
  }

  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > 20) {
    throw new Error('customHeaders cannot exceed 20 headers');
  }

  const validated: Record<string, string> = {};
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!name || !HEADER_NAME_REGEX.test(name)) {
      throw new Error(`Invalid HTTP header name: "${rawName}"`);
    }
    if (RESERVED_HEADERS.has(name.toLowerCase())) {
      throw new Error(`Header "${name}" is reserved and cannot be overridden`);
    }
    if (typeof rawValue !== 'string' || rawValue.length === 0 || rawValue.length > 4096) {
      throw new Error(`Header "${name}" value must be a non-empty string up to 4096 chars`);
    }
    if (/[\r\n]/.test(rawValue)) {
      throw new Error(`Header "${name}" contains illegal CR/LF characters`);
    }
    validated[name] = rawValue;
  }

  return validated;
}

export function encryptCustomHeaders(
  headers: Record<string, string>,
  keySecret?: string
): EncryptedHeadersMap {
  const validated = validateCustomHeaders(headers);
  const key = deriveEncryptionKey(keySecret);
  const encrypted: EncryptedHeadersMap = {};

  for (const [name, value] of Object.entries(validated)) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    encrypted[name] = {
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64')
    };
  }

  return encrypted;
}

export function decryptCustomHeaders(
  encrypted: EncryptedHeadersMap | null | undefined,
  keySecret?: string
): Record<string, string> {
  if (!encrypted || typeof encrypted !== 'object') {
    return {};
  }
  const key = deriveEncryptionKey(keySecret);
  const decrypted: Record<string, string> = {};

  for (const [name, envelope] of Object.entries(encrypted)) {
    if (!envelope || envelope.alg !== 'aes-256-gcm') {
      throw new Error(`Unsupported encryption metadata for header "${name}"`);
    }
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(envelope.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final()
    ]);
    decrypted[name] = plaintext.toString('utf8');
  }

  return decrypted;
}

export function redactCustomHeadersForLog(
  headers: Record<string, string>
): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const name of Object.keys(headers)) {
    redacted[name] = '[REDACTED]';
  }
  return redacted;
}

export function buildOutgoingWebhookHeaders(options: {
  signatureHeader: string;
  encryptedCustomHeaders?: EncryptedHeadersMap | null;
  keySecret?: string;
}): Record<string, string> {
  const custom = decryptCustomHeaders(options.encryptedCustomHeaders, options.keySecret);
  return {
    'Content-Type': 'application/json',
    ...custom,
    'StormSale-Signature': options.signatureHeader
  };
}

export class WebhookService {
  async registerWebhook(data: RegisterWebhookInput) {
    const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');
    const encryptedHeaders = data.customHeaders
      ? encryptCustomHeaders(data.customHeaders)
      : null;

    return prisma.webhookEndpoint.create({
      data: {
        organizationId: data.organizationId,
        name: data.name,
        url: data.url,
        secret,
        events: data.events.join(','),
        customHeaders: encryptedHeaders,
        isActive: true
      } as Record<string, unknown> as never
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

    const signatureHeader = `t=${timestamp},v1=${signature}`;
    const storedHeaders = (webhook as unknown as { customHeaders?: EncryptedHeadersMap | null })
      .customHeaders;
    const outgoingHeaders = buildOutgoingWebhookHeaders({
      signatureHeader,
      encryptedCustomHeaders: storedHeaders
    });

    await prisma.webhookEndpoint.update({
      where: { id: webhook.id },
      data: { totalDeliveries: { increment: 1 } }
    });

    return {
      status: 'delivered',
      endpointUrl: webhook.url,
      signatureHeader,
      customHeaderKeys: Object.keys(redactCustomHeadersForLog(
        decryptCustomHeaders(storedHeaders)
      )),
      injectedHeaderCount: Object.keys(outgoingHeaders).length,
      payload
    };
  }
}
