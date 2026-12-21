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
});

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
  };
  ipHashSalt: string;
  webhooks: {
    allowPrivateTargets: boolean;
    retryBaseMs: number;
    maxAttempts: number;
    timeoutMs: number;
  };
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

  const rpcUrl =
    raw.SOROBAN_RPC_URL ??
    (raw.STELLAR_NETWORK === 'TESTNET' ? 'https://soroban-testnet.stellar.org' : null);
  if (raw.STORMSALE_CONTRACT_ID && !rpcUrl) {
    problems.push('SOROBAN_RPC_URL is required for the PUBLIC network');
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
    },
    ipHashSalt,
    webhooks: {
      allowPrivateTargets: raw.WEBHOOK_ALLOW_PRIVATE_TARGETS,
      retryBaseMs: raw.WEBHOOK_RETRY_BASE_MS,
      maxAttempts: 3,
      timeoutMs: 5000,
    },
  };
}
