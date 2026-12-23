import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  NotFoundError,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import type { AppConfig, PaymentAsset } from '../config/env';

/**
 * The treasury is the platform-held Stellar account that delivers USDC/XLM
 * bought by card. It only ever sends from its own balance; it never holds or
 * moves user funds.
 */
export interface Treasury {
  readonly configured: boolean;
  readonly publicKey: string | null;
  /** Units of `asset` one US dollar buys right now (USDC is pegged 1:1). */
  assetPerUsd(asset: PaymentAsset): Promise<number>;
  /** Whether `address` can receive `asset`: ok, needs a trustline, or does not exist yet. */
  receiveStatus(address: string, asset: PaymentAsset): Promise<'ok' | 'needs_trustline' | 'no_account'>;
  /** Looks for an earlier delivery carrying `memo`, so retries never pay twice. */
  findDeliveryByMemo(memo: string): Promise<string | null>;
  /** Sends `amount` of `asset` to `address` with a text memo; returns the transaction hash. */
  deliver(address: string, asset: PaymentAsset, amount: string, memo: string, createAccount: boolean): Promise<string>;
}

export class TreasuryUnavailableError extends Error {}

export class HorizonTreasury implements Treasury {
  readonly configured = true;
  readonly publicKey: string;
  private readonly keypair: Keypair;
  private readonly server: Horizon.Server;
  private readonly usdc: Asset;

  constructor(
    private readonly config: Pick<AppConfig, 'horizonUrl' | 'usdcIssuer' | 'stellar'>,
    secret: string,
  ) {
    this.keypair = Keypair.fromSecret(secret);
    this.publicKey = this.keypair.publicKey();
    this.server = new Horizon.Server(config.horizonUrl, { allowHttp: config.horizonUrl.startsWith('http://') });
    this.usdc = new Asset('USDC', config.usdcIssuer);
  }

  private asset(code: PaymentAsset): Asset {
    return code === 'XLM' ? Asset.native() : this.usdc;
  }

  async assetPerUsd(asset: PaymentAsset): Promise<number> {
    if (asset === 'USDC') return 1;
    // Price XLM off the live DEX: what 100 USDC buys via the best strict-send path.
    const probe = 100;
    try {
      const { records } = await this.server.strictSendPaths(this.usdc, String(probe), [Asset.native()]).call();
      const best = Math.max(0, ...records.map((r) => Number(r.destination_amount)));
      if (!best) throw new TreasuryUnavailableError('No USDC→XLM path on the DEX right now');
      return best / probe;
    } catch (err) {
      if (err instanceof TreasuryUnavailableError) throw err;
      throw new TreasuryUnavailableError('Horizon is unreachable; cannot price XLM', { cause: err });
    }
  }

  async receiveStatus(address: string, asset: PaymentAsset) {
    try {
      const account = await this.server.loadAccount(address);
      if (asset === 'XLM') return 'ok' as const;
      const held = account.balances.some(
        (b) => 'asset_code' in b && b.asset_code === 'USDC' && 'asset_issuer' in b && b.asset_issuer === this.config.usdcIssuer,
      );
      return held ? ('ok' as const) : ('needs_trustline' as const);
    } catch (err) {
      if (err instanceof NotFoundError) return 'no_account' as const;
      throw new TreasuryUnavailableError('Horizon is unreachable', { cause: err });
    }
  }

  async findDeliveryByMemo(memo: string): Promise<string | null> {
    try {
      const page = await this.server.transactions().forAccount(this.publicKey).order('desc').limit(200).call();
      const hit = page.records.find((tx) => tx.successful && tx.memo_type === 'text' && tx.memo === memo);
      return hit?.hash ?? null;
    } catch (err) {
      throw new TreasuryUnavailableError('Horizon is unreachable', { cause: err });
    }
  }

  async deliver(address: string, asset: PaymentAsset, amount: string, memo: string, createAccount: boolean) {
    const source = await this.server.loadAccount(this.publicKey);
    const operation =
      createAccount && asset === 'XLM'
        ? Operation.createAccount({ destination: address, startingBalance: amount })
        : Operation.payment({ destination: address, asset: this.asset(asset), amount });
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.config.stellar.networkPassphrase })
      .addOperation(operation)
      .addMemo(Memo.text(memo))
      .setTimeout(60)
      .build();
    tx.sign(this.keypair);
    const result = await this.server.submitTransaction(tx);
    return result.hash;
  }
}

export const unconfiguredTreasury: Treasury = {
  configured: false,
  publicKey: null,
  async assetPerUsd() {
    throw new TreasuryUnavailableError('Card top-ups are not configured');
  },
  async receiveStatus() {
    throw new TreasuryUnavailableError('Card top-ups are not configured');
  },
  async findDeliveryByMemo() {
    return null;
  },
  async deliver(): Promise<string> {
    throw new TreasuryUnavailableError('Card top-ups are not configured');
  },
};

export function createTreasury(config: AppConfig): Treasury {
  if (!config.payments.enabled) return unconfiguredTreasury;
  return new HorizonTreasury(config, config.payments.treasurySecret);
}
