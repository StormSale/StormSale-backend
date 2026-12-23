import crypto from 'crypto';
import http from 'http';
import { Keypair } from '@stellar/stellar-sdk';
import { createApp } from '../../app';
import { loadConfig } from '../../config/env';
import type { AppContext } from '../../core/context';
import { createPrismaClient } from '../../core/db';
import {
  ChainUnavailableError,
  OnChainAdminCache,
  type ChainReader,
  type OnChainCampaign,
  type OnChainRole,
} from '../../stellar/chain';
import { sep53Digest } from '../../stellar/signature';
import type { PaymentAsset } from '../../config/env';
import { createPolarGateway, type CheckoutRequest } from '../../modules/payments/polar';
import { TreasuryUnavailableError, type Treasury } from '../../stellar/treasury';
import { SoftAuthenticator } from './soft-authenticator';

/** In-memory stand-in for the Soroban contract (the database stays real). */
export class FakeChain implements ChainReader {
  configured = true;
  available = true;
  campaigns = new Map<number, OnChainCampaign>();
  roles = new Map<string, OnChainRole>();
  paused = false;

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
  async isPaused() {
    if (!this.available) throw new ChainUnavailableError('rpc down');
    return this.paused;
  }
}

/** In-memory treasury: records deliveries instead of submitting to Horizon. */
export class FakeTreasury implements Treasury {
  configured = true;
  publicKey = Keypair.random().publicKey();
  xlmPerUsd = 8;
  available = true;
  /** address -> receive status (default 'ok'). */
  receive = new Map<string, 'ok' | 'needs_trustline' | 'no_account'>();
  deliveries: { address: string; asset: PaymentAsset; amount: string; memo: string; createAccount: boolean; hash: string }[] = [];
  /** Makes the next deliver() submit and then throw (e.g. a timeout after the network accepted it). */
  failAfterSubmitOnce = false;
  failBeforeSubmitOnce = false;

  async assetPerUsd(asset: PaymentAsset) {
    if (!this.available) throw new TreasuryUnavailableError('horizon down');
    return asset === 'USDC' ? 1 : this.xlmPerUsd;
  }
  async receiveStatus(address: string) {
    if (!this.available) throw new TreasuryUnavailableError('horizon down');
    return this.receive.get(address) ?? 'ok';
  }
  async findDeliveryByMemo(memo: string) {
    return this.deliveries.find((d) => d.memo === memo)?.hash ?? null;
  }
  async deliver(address: string, asset: PaymentAsset, amount: string, memo: string, createAccount: boolean) {
    if (this.failBeforeSubmitOnce) {
      this.failBeforeSubmitOnce = false;
      throw new Error('tx_bad_seq');
    }
    const hash = randomTxHash();
    this.deliveries.push({ address, asset, amount, memo, createAccount, hash });
    if (this.failAfterSubmitOnce) {
      this.failAfterSubmitOnce = false;
      throw new Error('timeout waiting for Horizon');
    }
    return hash;
  }
}

/** Polar webhook signing secret used by the harness (Standard Webhooks format). */
export const POLAR_TEST_SECRET = `whsec_${Buffer.from('stormsale-test-webhook-key-32bytes!!').toString('base64')}`;

/** Signs a payload exactly as Polar does (Standard Webhooks: HMAC-SHA256 over id.timestamp.body). */
export function signPolarWebhook(body: string, secret = POLAR_TEST_SECRET, id = `msg_${crypto.randomUUID()}`) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const signature = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}` };
}

export interface Harness {
  baseUrl: string;
  ctx: AppContext;
  chain: FakeChain;
  treasury: FakeTreasury;
  /** Checkouts the fake Polar gateway created. */
  checkouts: (CheckoutRequest & { id: string })[];
  admin: Keypair;
  request: (method: string, path: string, opts?: { body?: unknown; token?: string; headers?: Record<string, string>; raw?: string }) => Promise<{ status: number; body: any; headers: Headers }>;
  /** Enrolls a passkey for `keypair` (with ownership proof) and returns a session token. */
  login: (keypair: Keypair, authenticator?: SoftAuthenticator) => Promise<string>;
  /** Signs in again with an already-enrolled passkey. */
  passkeyLogin: (authenticator: SoftAuthenticator, credentialId?: string) => Promise<{ status: number; body: any }>;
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
    POLAR_ACCESS_TOKEN: 'polar_oat_test',
    POLAR_WEBHOOK_SECRET: POLAR_TEST_SECRET,
    POLAR_PRODUCT_ID: 'prod_test',
    TREASURY_SECRET: Keypair.random().secret(),
    PUBLIC_API_URL: 'https://api.stormsale.test',
  });
  const treasury = new FakeTreasury();
  const checkouts: Harness['checkouts'] = [];
  const polar = createPolarGateway(config);
  polar.createCheckout = async (request) => {
    const id = `chk_${crypto.randomUUID()}`;
    checkouts.push({ ...request, id });
    return { id, url: `https://sandbox.polar.sh/checkout/${id}`, expiresAt: new Date(Date.now() + 3600_000) };
  };
  const chain = new FakeChain();
  const db = createPrismaClient(databaseUrl);
  // TTL 0: never cache on-chain role lookups, so tests can change roles freely.
  const ctx: AppContext = {
    config,
    db,
    chain,
    adminRoles: new OnChainAdminCache(chain, 0),
    polar,
    treasury,
    fetch: globalThis.fetch,
  };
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

  const login = async (keypair: Keypair, authenticator = new SoftAuthenticator()) => {
    const address = keypair.publicKey();
    const started = await request('POST', '/api/auth/passkey/register/options', { body: { address } });
    if (started.status !== 201) throw new Error(`register/options failed: ${JSON.stringify(started.body)}`);
    const response = authenticator.create(started.body.options);
    const ownershipSignature = Buffer.from(keypair.sign(sep53Digest(started.body.ownershipMessage))).toString('base64');
    const verified = await request('POST', '/api/auth/passkey/register/verify', {
      body: { address, response, ownershipSignature },
    });
    if (verified.status !== 201) throw new Error(`login failed: ${JSON.stringify(verified.body)}`);
    return verified.body.token as string;
  };

  const passkeyLogin: Harness['passkeyLogin'] = async (authenticator, credentialId) => {
    const started = await request('POST', '/api/auth/passkey/login/options', { body: {} });
    const response = authenticator.get(started.body.options, credentialId);
    return request('POST', '/api/auth/passkey/login/verify', { body: { response } });
  };

  return {
    baseUrl,
    ctx,
    chain,
    treasury,
    checkouts,
    admin,
    request,
    login,
    passkeyLogin,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.$disconnect();
    },
  };
}

export const randomTxHash = () =>
  Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(i * 7 + Math.floor(Math.random() * 16)) % 16]).join('');
