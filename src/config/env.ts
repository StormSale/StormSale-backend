import crypto from 'crypto';
import { Networks, StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

/**
 * Typed, validated runtime configuration.
 *
 * Production refuses to start when a security-relevant variable is missing,
 * instead of silently falling back to an insecure default.
 */

const csv = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const rawSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  CORS_ORIGIN: z.string().optional(),
  TRUST_PROXY: z.string().default('false'),
  STELLAR_NETWORK: z
    .string()
    .default('TESTNET')
    .transform((value) => value.trim().toUpperCase())
    .pipe(z.enum(['TESTNET', 'PUBLIC'])),
  SOROBAN_RPC_URL: z.string().url().optional(),
  STORMSALE_CONTRACT_ID: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || StrKey.isValidContract(value), {
      message: 'STORMSALE_CONTRACT_ID must be a valid Soroban contract id (C...)',
    }),
  JWT_SECRET: z.string().optional(),
  JWT_TTL_SECONDS: z.coerce.number().int().positive().default(24 * 60 * 60),
  ADMIN_ADDRESSES: z.string().optional(),
  IP_HASH_SALT: z.string().optional(),
  WEBHOOK_ALLOW_PRIVATE_TARGETS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  WEBHOOK_RETRY_BASE_MS: z.coerce.number().int().nonnegative().default(500),
  WEBAUTHN_RP_ID: z.string().trim().optional(),
  WEBAUTHN_RP_NAME: z.string().trim().default('StormSale Protocol'),
  WEBAUTHN_ORIGINS: z.string().optional(),
  ADMIN_ROLE_CACHE_SECONDS: z.coerce.number().int().nonnegative().default(60),
  STELLAR_HORIZON_URL: z.string().url().optional(),
  // Card top-ups (Polar.sh). Enabled only when all four are set.
  POLAR_ACCESS_TOKEN: z.string().trim().optional(),
  POLAR_WEBHOOK_SECRET: z.string().trim().optional(),
  POLAR_PRODUCT_ID: z.string().trim().optional(),
  POLAR_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  POLAR_SUCCESS_URL: z.string().url().optional(),
  /** Secret seed (S...) of the account that delivers purchased USDC/XLM. */
  TREASURY_SECRET: z.string().trim().optional(),
  PAYMENTS_FEE_BPS: z.coerce.number().int().min(0).max(2000).default(150),
  PAYMENTS_MIN_USD: z.coerce.number().positive().default(5),
  PAYMENTS_MAX_USD: z.coerce.number().positive().default(1000),
  /** Public base URL of this API, used as the SEP-24 on_change_callback host. */
  PUBLIC_API_URL: z.string().url().optional(),
});

/** Circle USDC issuers (match the frontend's ISSUERS table). */
export const USDC_ISSUERS = {
  TESTNET: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  PUBLIC: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
} as const;

export type PaymentAsset = 'USDC' | 'XLM';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  databaseUrl: string;
  corsOrigins: string[];
  trustProxy: boolean | number | string;
  stellar: {
    network: 'TESTNET' | 'PUBLIC';
    networkPassphrase: string;
    rpcUrl: string | null;
    contractId: string | null;
  };
  auth: {
    jwtSecret: Uint8Array;
    jwtTtlSeconds: number;
    adminAddresses: Set<string>;
    challengeTtlSeconds: number;
    /** How long an on-chain Admin role lookup is trusted before re-checking. */
    adminRoleCacheSeconds: number;
  };
  webauthn: {
    /** Relying-party id: the frontend's registrable domain (e.g. stormsale.app). */
    rpId: string;
    rpName: string;
    /** Exact origins a passkey ceremony may come from (e.g. https://stormsale.app). */
    origins: string[];
  };
  ipHashSalt: string;
  horizonUrl: string;
  usdcIssuer: string;
  payments: {
    /** True when Polar card top-ups are fully configured. */
    enabled: boolean;
    polar: {
      accessToken: string;
      webhookSecret: string;
      productId: string;
      environment: 'sandbox' | 'production';
      /** Polar replaces {CHECKOUT_ID} with the checkout id. */
      successUrl: string;
    };
    treasurySecret: string;
    feeBps: number;
    minUsd: number;
    maxUsd: number;
    assets: PaymentAsset[];
  };
  /** Base URL anchors call back on (SEP-24 on_change_callback); null disables callbacks. */
  publicApiUrl: string | null;
  webhooks: {
    allowPrivateTargets: boolean;
    retryBaseMs: number;
    maxAttempts: number;
    timeoutMs: number;
  };
}

function hostnameOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return '';
  }
}

function parseTrustProxy(value: string): boolean | number | string {
  if (value === 'true') return true;
  if (value === 'false' || value === '') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value; // e.g. "loopback, linklocal" or a CIDR list understood by Express
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = rawSchema.parse(env);
  const isProduction = raw.NODE_ENV === 'production';
  const problems: string[] = [];

  const corsOrigins = csv(raw.CORS_ORIGIN);
  if (corsOrigins.includes('*')) {
    problems.push('CORS_ORIGIN must list explicit origins; "*" is not allowed');
  }
  if (isProduction && corsOrigins.length === 0) {
    problems.push('CORS_ORIGIN is required in production (comma-separated frontend origins)');
  }

  if (isProduction && (!raw.JWT_SECRET || raw.JWT_SECRET.length < 32)) {
    problems.push('JWT_SECRET (at least 32 characters) is required in production');
  }
  if (isProduction && (!raw.IP_HASH_SALT || raw.IP_HASH_SALT.length < 16)) {
    problems.push('IP_HASH_SALT (at least 16 characters) is required in production');
  }
  if (isProduction && !raw.STORMSALE_CONTRACT_ID) {
    problems.push('STORMSALE_CONTRACT_ID is required in production (campaign metadata is verified on-chain)');
  }
  if (isProduction && raw.WEBHOOK_ALLOW_PRIVATE_TARGETS) {
    problems.push('WEBHOOK_ALLOW_PRIVATE_TARGETS must be false in production');
  }

  const adminAddresses = csv(raw.ADMIN_ADDRESSES).map((address) => address.toUpperCase());
  for (const address of adminAddresses) {
    if (!StrKey.isValidEd25519PublicKey(address)) {
      problems.push(`ADMIN_ADDRESSES contains an invalid Stellar account: ${address}`);
    }
  }

  const webauthnOrigins = csv(raw.WEBAUTHN_ORIGINS ?? raw.CORS_ORIGIN);
  const defaultOrigins = isProduction ? [] : ['http://localhost:5173'];
  const origins = webauthnOrigins.length > 0 ? webauthnOrigins : defaultOrigins;
  for (const origin of origins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      problems.push(`WEBAUTHN_ORIGINS contains an invalid origin: ${origin}`);
      continue;
    }
    if (parsed.origin !== origin) {
      problems.push(`WEBAUTHN_ORIGINS entries must be bare origins (no path or trailing slash): ${origin}`);
    }
    if (isProduction && parsed.protocol !== 'https:') {
      problems.push(`WEBAUTHN_ORIGINS must use https in production: ${origin}`);
    }
  }
  const rpId = raw.WEBAUTHN_RP_ID || (origins[0] ? hostnameOf(origins[0]) : '');
  if (isProduction && !raw.WEBAUTHN_RP_ID) {
    problems.push('WEBAUTHN_RP_ID is required in production (the frontend domain passkeys are bound to)');
  }
  for (const origin of origins) {
    const host = hostnameOf(origin);
    if (host && rpId && host !== rpId && !host.endsWith(`.${rpId}`)) {
      problems.push(`WEBAUTHN_RP_ID (${rpId}) must equal or be a parent domain of ${origin}`);
    }
  }

  const rpcUrl =
    raw.SOROBAN_RPC_URL ??
    (raw.STELLAR_NETWORK === 'TESTNET' ? 'https://soroban-testnet.stellar.org' : null);
  if (raw.STORMSALE_CONTRACT_ID && !rpcUrl) {
    problems.push('SOROBAN_RPC_URL is required for the PUBLIC network');
  }

  const polarValues = [raw.POLAR_ACCESS_TOKEN, raw.POLAR_WEBHOOK_SECRET, raw.POLAR_PRODUCT_ID, raw.TREASURY_SECRET];
  const polarSet = polarValues.filter(Boolean).length;
  if (polarSet > 0 && polarSet < polarValues.length) {
    problems.push(
      'Card top-ups need all of POLAR_ACCESS_TOKEN, POLAR_WEBHOOK_SECRET, POLAR_PRODUCT_ID and TREASURY_SECRET (or none)',
    );
  }
  if (raw.TREASURY_SECRET && !StrKey.isValidEd25519SecretSeed(raw.TREASURY_SECRET)) {
    problems.push('TREASURY_SECRET must be a valid Stellar secret seed (S...)');
  }
  if (isProduction && polarSet > 0 && raw.POLAR_ENVIRONMENT !== 'production' && raw.STELLAR_NETWORK === 'PUBLIC') {
    problems.push('POLAR_ENVIRONMENT must be production when STELLAR_NETWORK is PUBLIC');
  }
  if (raw.PAYMENTS_MIN_USD > raw.PAYMENTS_MAX_USD) {
    problems.push('PAYMENTS_MIN_USD must not exceed PAYMENTS_MAX_USD');
  }
  if (isProduction && raw.PUBLIC_API_URL && !raw.PUBLIC_API_URL.startsWith('https://')) {
    problems.push('PUBLIC_API_URL must use https in production');
  }

  if (problems.length > 0) {
    throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`);
  }

  // Development/test only: ephemeral secrets (sessions reset on restart).
  const jwtSecret = raw.JWT_SECRET ?? crypto.randomBytes(48).toString('hex');
  const ipHashSalt = raw.IP_HASH_SALT ?? crypto.randomBytes(24).toString('hex');

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    port: raw.PORT,
    databaseUrl: raw.DATABASE_URL,
    corsOrigins: corsOrigins.length > 0 ? corsOrigins : isProduction ? [] : ['http://localhost:5173'],
    trustProxy: parseTrustProxy(raw.TRUST_PROXY),
    stellar: {
      network: raw.STELLAR_NETWORK,
      networkPassphrase: raw.STELLAR_NETWORK === 'PUBLIC' ? Networks.PUBLIC : Networks.TESTNET,
      rpcUrl,
      contractId: raw.STORMSALE_CONTRACT_ID || null,
    },
    auth: {
      jwtSecret: new TextEncoder().encode(jwtSecret),
      jwtTtlSeconds: raw.JWT_TTL_SECONDS,
      adminAddresses: new Set(adminAddresses),
      challengeTtlSeconds: 5 * 60,
      adminRoleCacheSeconds: raw.ADMIN_ROLE_CACHE_SECONDS,
    },
    webauthn: { rpId, rpName: raw.WEBAUTHN_RP_NAME, origins },
    ipHashSalt,
    horizonUrl:
      raw.STELLAR_HORIZON_URL ??
      (raw.STELLAR_NETWORK === 'PUBLIC' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'),
    usdcIssuer: USDC_ISSUERS[raw.STELLAR_NETWORK],
    payments: {
      enabled: polarSet === polarValues.length,
      polar: {
        accessToken: raw.POLAR_ACCESS_TOKEN ?? '',
        webhookSecret: raw.POLAR_WEBHOOK_SECRET ?? '',
        productId: raw.POLAR_PRODUCT_ID ?? '',
        environment: raw.POLAR_ENVIRONMENT,
        successUrl:
          raw.POLAR_SUCCESS_URL ??
          `${(corsOrigins[0] ?? 'http://localhost:5173').replace(/\/$/, '')}/?view=funds&checkout_id={CHECKOUT_ID}`,
      },
      treasurySecret: raw.TREASURY_SECRET ?? '',
      feeBps: raw.PAYMENTS_FEE_BPS,
      minUsd: raw.PAYMENTS_MIN_USD,
      maxUsd: raw.PAYMENTS_MAX_USD,
      assets: ['USDC', 'XLM'],
    },
    publicApiUrl: raw.PUBLIC_API_URL ? raw.PUBLIC_API_URL.replace(/\/$/, '') : null,
    webhooks: {
      allowPrivateTargets: raw.WEBHOOK_ALLOW_PRIVATE_TARGETS,
      retryBaseMs: raw.WEBHOOK_RETRY_BASE_MS,
      maxAttempts: 3,
      timeoutMs: 5000,
    },
  };
}
