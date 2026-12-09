import crypto from 'crypto';
import dns from 'dns/promises';

export interface CustomDomainRecord {
  domain: string;
  organizationId?: string | null;
  affiliateWallet?: string | null;
  verificationToken: string;
  isVerified: boolean;
  sslStatus: 'pending' | 'active' | 'failed';
}

export const PRIMARY_DOMAINS = new Set(['stormsale.io', 'www.stormsale.io', 'localhost', '127.0.0.1']);

export function normalizeHostHeader(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const cleaned = hostHeader.trim().toLowerCase().split(':')[0];
  if (!cleaned || !/^[a-z0-9.-]+$/.test(cleaned)) return null;
  return cleaned;
}

export function isCustomHost(hostHeader: string | undefined): boolean {
  const host = normalizeHostHeader(hostHeader);
  if (!host) return false;
  return !PRIMARY_DOMAINS.has(host);
}

export function expectedTxtRecordValue(verificationToken: string): string {
  return `stormsale-verify=${verificationToken}`;
}

export class DomainService {
  private readonly store = new Map<string, CustomDomainRecord>();
  private readonly resolveTxtFn: (hostname: string) => Promise<string[][]>;

  constructor(resolveTxtFn?: (hostname: string) => Promise<string[][]>) {
    this.resolveTxtFn = resolveTxtFn ?? ((host) => dns.resolveTxt(host));
  }

  registerDomain(input: {
    domain: string;
    organizationId?: string;
    affiliateWallet?: string;
  }): CustomDomainRecord {
    const normalized = normalizeHostHeader(input.domain);
    if (!normalized || PRIMARY_DOMAINS.has(normalized)) {
      throw new Error('Invalid or reserved custom domain');
    }
    const existing = this.store.get(normalized);
    if (existing) {
      throw new Error(`Domain '${normalized}' is already registered`);
    }
    const record: CustomDomainRecord = {
      domain: normalized,
      organizationId: input.organizationId ?? null,
      affiliateWallet: input.affiliateWallet ? input.affiliateWallet.toLowerCase() : null,
      verificationToken: crypto.randomBytes(16).toString('hex'),
      isVerified: false,
      sslStatus: 'pending',
    };
    this.store.set(normalized, record);
    return record;
  }

  async verifyDomainTxt(domain: string): Promise<{ verified: boolean; record: CustomDomainRecord | null }> {
    const normalized = normalizeHostHeader(domain);
    if (!normalized) return { verified: false, record: null };
    const record = this.store.get(normalized);
    if (!record) return { verified: false, record: null };

    const expected = expectedTxtRecordValue(record.verificationToken);
    try {
      const txtRows = await this.resolveTxtFn(`_stormsale.${normalized}`);
      const flattened = txtRows.map((chunks) => chunks.join(''));
      if (flattened.includes(expected)) {
        record.isVerified = true;
        record.sslStatus = 'active';
        return { verified: true, record };
      }
      return { verified: false, record };
    } catch {
      return { verified: false, record };
    }
  }

  resolveVerifiedDomain(hostHeader: string | undefined): CustomDomainRecord | null {
    const normalized = normalizeHostHeader(hostHeader);
    if (!normalized) return null;
    const record = this.store.get(normalized);
    if (!record || !record.isVerified) return null;
    return record;
  }
}

export const defaultDomainService = new DomainService();
