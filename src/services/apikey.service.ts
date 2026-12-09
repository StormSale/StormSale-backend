import crypto from 'crypto';
import { prisma } from '../config/prisma';

export const API_KEY_PREFIX = 'storm_live_';

export interface CreateApiKeyInput {
  organizationId: string;
  name: string;
  scopes: string[];
  expiresInDays?: number;
}

export interface StoredApiKeyRecord {
  id: string;
  organizationId: string;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export interface ApiKeyVerificationResult {
  valid: boolean;
  reason?: string;
  statusCode?: 401 | 403;
  record?: StoredApiKeyRecord;
  scopes?: string[];
}

export function hashApiKey(plaintextKey: string): string {
  return crypto.createHash('sha256').update(plaintextKey, 'utf8').digest('hex');
}

export function generateApiKeyToken(): {
  plaintextKey: string;
  prefix: string;
  keyHash: string;
} {
  const randomHex = crypto.randomBytes(24).toString('hex');
  const plaintextKey = `${API_KEY_PREFIX}${randomHex}`;
  const prefix = plaintextKey.slice(0, API_KEY_PREFIX.length + 8);
  const keyHash = hashApiKey(plaintextKey);
  return { plaintextKey, prefix, keyHash };
}

export function parseApiKeyScopes(scopesCsv: string): string[] {
  return scopesCsv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function verifyApiKeyRecord(options: {
  plaintextKey: string;
  record: StoredApiKeyRecord | null;
  requiredScope?: string;
  now?: Date;
}): ApiKeyVerificationResult {
  if (!options.plaintextKey.startsWith(API_KEY_PREFIX)) {
    return { valid: false, statusCode: 401, reason: 'Invalid API key prefix' };
  }
  if (!options.record) {
    return { valid: false, statusCode: 401, reason: 'API key not found' };
  }

  const candidateHash = hashApiKey(options.plaintextKey);
  const expectedBuf = Buffer.from(options.record.keyHash, 'hex');
  const actualBuf = Buffer.from(candidateHash, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { valid: false, statusCode: 401, reason: 'Invalid API key signature' };
  }

  const now = options.now ?? new Date();
  if (options.record.revokedAt && options.record.revokedAt.getTime() <= now.getTime()) {
    return { valid: false, statusCode: 401, reason: 'API key has been revoked' };
  }
  if (options.record.expiresAt && options.record.expiresAt.getTime() <= now.getTime()) {
    return { valid: false, statusCode: 401, reason: 'API key has expired' };
  }

  const scopes = parseApiKeyScopes(options.record.scopes);
  if (
    options.requiredScope &&
    !scopes.includes('*') &&
    !scopes.includes(options.requiredScope)
  ) {
    return {
      valid: false,
      statusCode: 403,
      reason: `API key lacks required scope: ${options.requiredScope}`
    };
  }

  return {
    valid: true,
    record: options.record,
    scopes
  };
}

export class ApiKeyService {
  async createApiKey(input: CreateApiKeyInput, now: Date = new Date()) {
    if (!input.scopes || input.scopes.length === 0) {
      throw new Error('At least one scope is required');
    }
    const { plaintextKey, prefix, keyHash } = generateApiKeyToken();
    const expiresAt =
      input.expiresInDays && input.expiresInDays > 0
        ? new Date(now.getTime() + input.expiresInDays * 86400 * 1000)
        : null;

    const apiKeyModel = (prisma as unknown as Record<string, { create: (args: unknown) => Promise<StoredApiKeyRecord> }>).apiKey;
    const created = await apiKeyModel.create({
      data: {
        organizationId: input.organizationId,
        name: input.name,
        prefix,
        keyHash,
        scopes: input.scopes.join(','),
        expiresAt
      }
    });

    // Return plaintextKey ONLY once at creation time
    return {
      id: created.id,
      organizationId: created.organizationId,
      name: created.name,
      prefix: created.prefix,
      scopes: parseApiKeyScopes(created.scopes),
      expiresAt: created.expiresAt,
      apiKey: plaintextKey
    };
  }

  async revokeApiKey(id: string, now: Date = new Date()) {
    const apiKeyModel = (prisma as unknown as Record<string, { update: (args: unknown) => Promise<StoredApiKeyRecord> }>).apiKey;
    return apiKeyModel.update({
      where: { id },
      data: { revokedAt: now }
    });
  }

  async findByPlaintextKey(plaintextKey: string): Promise<StoredApiKeyRecord | null> {
    if (!plaintextKey.startsWith(API_KEY_PREFIX)) {
      return null;
    }
    const keyHash = hashApiKey(plaintextKey);
    const apiKeyModel = (prisma as unknown as Record<string, { findUnique: (args: unknown) => Promise<StoredApiKeyRecord | null> }>).apiKey;
    return apiKeyModel.findUnique({ where: { keyHash } });
  }
}
