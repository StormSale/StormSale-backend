import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

/**
 * Read-only access to the StormSale Soroban contract. The contract is the
 * source of truth for campaign terms, escrow and roles; the backend only keeps
 * off-chain metadata next to it.
 */

export type OnChainRole = 'Admin' | 'Advertiser' | 'Affiliate' | 'Auditor';

export interface OnChainCampaign {
  id: number;
  advertiser: string;
  commissionRateBps: number;
  clearingPeriodSecs: number;
  budgetStroops: bigint;
  active: boolean;
  audience: 'B2B' | 'B2C';
}

export interface ChainReader {
  /** False when no contract id is configured; callers must then skip on-chain checks. */
  readonly configured: boolean;
  getCampaign(campaignId: number): Promise<OnChainCampaign | null>;
  getRole(address: string): Promise<OnChainRole | null>;
  isPaused(): Promise<boolean>;
}

export class ChainUnavailableError extends Error {}

/** Contract error codes from Storm-Contract/contracts/stormsale/src/errors.rs */
const CAMPAIGN_NOT_FOUND = 5;

export const unconfiguredChainReader: ChainReader = {
  configured: false,
  async getCampaign() {
    throw new ChainUnavailableError('STORMSALE_CONTRACT_ID is not configured');
  },
  async getRole() {
    throw new ChainUnavailableError('STORMSALE_CONTRACT_ID is not configured');
  },
  async isPaused() {
    throw new ChainUnavailableError('STORMSALE_CONTRACT_ID is not configured');
  },
};

export class SorobanChainReader implements ChainReader {
  readonly configured = true;
  private readonly server: rpc.Server;
  private readonly contract: Contract;
  // Simulation needs a syntactically valid source account; it does not have to exist.
  private readonly simulationSource = Keypair.random().publicKey();

  constructor(
    rpcUrl: string,
    contractId: string,
    private readonly networkPassphrase: string,
  ) {
    this.server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
    this.contract = new Contract(contractId);
  }

  private async simulate(method: string, ...args: xdr.ScVal[]) {
    const tx = new TransactionBuilder(new Account(this.simulationSource, '0'), {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();

    let result: rpc.Api.SimulateTransactionResponse;
    try {
      result = await this.server.simulateTransaction(tx);
    } catch (err) {
      throw new ChainUnavailableError(`Soroban RPC unreachable: ${(err as Error).message}`);
    }
    if (rpc.Api.isSimulationError(result)) {
      return { ok: false as const, error: result.error };
    }
    return { ok: true as const, value: result.result ? scValToNative(result.result.retval) : undefined };
  }

  async getCampaign(campaignId: number): Promise<OnChainCampaign | null> {
    const res = await this.simulate('get_campaign', nativeToScVal(campaignId, { type: 'u32' }));
    if (!res.ok) {
      if (new RegExp(`Error\\(Contract, #${CAMPAIGN_NOT_FOUND}\\)`).test(res.error)) return null;
      throw new ChainUnavailableError(`get_campaign simulation failed: ${res.error}`);
    }
    const raw = res.value as Record<string, unknown> | undefined;
    if (!raw) return null;
    return {
      id: Number(raw.id),
      advertiser: String(raw.advertiser),
      commissionRateBps: Number(raw.commission_rate),
      clearingPeriodSecs: Number(raw.clearing_period),
      budgetStroops: BigInt(raw.budget as bigint | number | string),
      active: Boolean(raw.active),
      audience: Number(raw.audience) === 1 ? 'B2B' : 'B2C',
    };
  }

  async getRole(address: string): Promise<OnChainRole | null> {
    const res = await this.simulate('get_role', new Address(address).toScVal());
    if (!res.ok) throw new ChainUnavailableError(`get_role simulation failed: ${res.error}`);
    // A unit enum variant decodes as ["Advertiser"] (ScVec of one Symbol).
    const value = Array.isArray(res.value) ? res.value[0] : res.value;
    return typeof value === 'string' ? (value as OnChainRole) : null;
  }

  async isPaused(): Promise<boolean> {
    const res = await this.simulate('is_paused');
    if (!res.ok) throw new ChainUnavailableError(`is_paused simulation failed: ${res.error}`);
    return Boolean(res.value);
  }
}

/**
 * Answers "does this account hold the contract's Admin role?" with a short
 * cache, so authenticated requests do not each cost an RPC simulation.
 * RPC failures are never cached and resolve to `false` (fail closed).
 */
export class OnChainAdminCache {
  private readonly entries = new Map<string, { isAdmin: boolean; expiresAt: number }>();

  constructor(
    private readonly chain: ChainReader,
    private readonly ttlMs: number,
  ) {}

  async isAdmin(address: string): Promise<boolean> {
    if (!this.chain.configured) return false;
    const now = Date.now();
    const cached = this.entries.get(address);
    if (cached && cached.expiresAt > now) return cached.isAdmin;
    try {
      const isAdmin = (await this.chain.getRole(address)) === 'Admin';
      if (this.ttlMs > 0) this.entries.set(address, { isAdmin, expiresAt: now + this.ttlMs });
      if (this.entries.size > 10_000) this.entries.clear();
      return isAdmin;
    } catch (err) {
      if (err instanceof ChainUnavailableError) return false;
      throw err;
    }
  }

  invalidate(address?: string) {
    if (address) this.entries.delete(address);
    else this.entries.clear();
  }
}

export function createChainReader(stellar: {
  rpcUrl: string | null;
  contractId: string | null;
  networkPassphrase: string;
}): ChainReader {
  if (!stellar.contractId || !stellar.rpcUrl) return unconfiguredChainReader;
  return new SorobanChainReader(stellar.rpcUrl, stellar.contractId, stellar.networkPassphrase);
}
