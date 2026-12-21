import http from 'http';
import { Keypair } from '@stellar/stellar-sdk';
import { createApp } from '../../app';
import { loadConfig } from '../../config/env';
import type { AppContext } from '../../core/context';
import { createPrismaClient } from '../../core/db';
import { ChainUnavailableError, type ChainReader, type OnChainCampaign, type OnChainRole } from '../../stellar/chain';
import { sep53Digest } from '../../stellar/signature';

/** In-memory stand-in for the Soroban contract (the database stays real). */
export class FakeChain implements ChainReader {
  configured = true;
  available = true;
  campaigns = new Map<number, OnChainCampaign>();
  roles = new Map<string, OnChainRole>();

  addCampaign(id: number, advertiser: string, overrides: Partial<OnChainCampaign> = {}) {
    this.campaigns.set(id, {
      id,
      advertiser,
      commissionRateBps: 1000,
      clearingPeriodSecs: 0,
      budgetStroops: 5_000_000_000n,
      active: true,
      audience: 'B2C',
      ...overrides,
    });
  }
  async getCampaign(id: number) {
    if (!this.available) throw new ChainUnavailableError('rpc down');
    return this.campaigns.get(id) ?? null;
  }
  async getRole(address: string) {
    if (!this.available) throw new ChainUnavailableError('rpc down');
    return this.roles.get(address) ?? 'Affiliate';
  }
}

export interface Harness {
  baseUrl: string;
  ctx: AppContext;
  chain: FakeChain;
  admin: Keypair;
  request: (method: string, path: string, opts?: { body?: unknown; token?: string; headers?: Record<string, string>; raw?: string }) => Promise<{ status: number; body: any; headers: Headers }>;
  login: (keypair: Keypair) => Promise<string>;
  close: () => Promise<void>;
}

export async function startHarness(databaseUrl: string): Promise<Harness> {
  const admin = Keypair.random();
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    JWT_SECRET: 'test-secret-that-is-definitely-longer-than-32-chars',
    IP_HASH_SALT: 'test-ip-hash-salt-value',
    ADMIN_ADDRESSES: admin.publicKey(),
    CORS_ORIGIN: 'http://localhost:5173',
    WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true',
    WEBHOOK_RETRY_BASE_MS: '0',
  });
  const chain = new FakeChain();
  const db = createPrismaClient(databaseUrl);
  const ctx: AppContext = { config, db, chain, fetch: globalThis.fetch };
  const server = http.createServer(createApp(ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  const request: Harness['request'] = async (method, path, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.body !== undefined || opts.raw !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(baseUrl + path, {
      method,
      headers,
      redirect: 'manual',
      body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, body, headers: res.headers };
  };

  const login = async (keypair: Keypair) => {
    const challenge = await request('POST', '/api/auth/challenge', { body: { address: keypair.publicKey() } });
    const signature = Buffer.from(keypair.sign(sep53Digest(challenge.body.message))).toString('base64');
    const verified = await request('POST', '/api/auth/verify', {
      body: { address: keypair.publicKey(), nonce: challenge.body.nonce, signature },
    });
    if (verified.status !== 200) throw new Error(`login failed: ${JSON.stringify(verified.body)}`);
    return verified.body.token as string;
  };

  return {
    baseUrl,
    ctx,
    chain,
    admin,
    request,
    login,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.$disconnect();
    },
  };
}

export const randomTxHash = () =>
  Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(i * 7 + Math.floor(Math.random() * 16)) % 16]).join('');
