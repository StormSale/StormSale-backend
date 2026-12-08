export const DEFAULT_LOW_TTL_THRESHOLD_LEDGERS = 100_000; // ~5 days at ~5s/ledger
export const SECONDS_PER_LEDGER = 5;

export interface MonitoredContractTarget {
  campaignId: string;
  onChainId: string;
  ledgerKeyXdr: string;
  advertiserAddress: string;
  organizationId?: string | null;
}

export interface RpcLedgerEntry {
  key: string;
  liveUntilLedgerSeq?: number;
}

export interface GetLedgerEntriesRpcResponse {
  result?: {
    latestLedger?: number;
    entries?: RpcLedgerEntry[];
  };
  error?: {
    code?: number;
    message?: string;
  };
}

export interface LowTtlAlertPayload {
  event: 'contract.ttl_expiring_soon';
  campaignId: string;
  onChainId: string;
  advertiserAddress: string;
  organizationId?: string | null;
  remainingLedgers: number;
  estimatedHoursRemaining: number;
  liveUntilLedgerSeq: number;
  latestLedger: number;
  recommendedAction: 'extend_ttl';
}

export interface TtlStatusRecord {
  campaignId: string;
  onChainId: string;
  remainingLedgers: number;
  liveUntilLedgerSeq: number;
  latestLedger: number;
  warning: 'EXPIRING_SOON' | null;
  alertDispatched: boolean;
  cleared: boolean;
}

export interface TtlMonitorOptions {
  rpcUrl?: string;
  thresholdLedgers?: number;
  fetchFn?: typeof fetch;
  onAlert?: (payload: LowTtlAlertPayload) => Promise<void> | void;
}

export class ContractTtlMonitorWorker {
  private readonly rpcUrl: string;
  private readonly thresholdLedgers: number;
  private readonly fetchFn: typeof fetch;
  private readonly onAlert?: (payload: LowTtlAlertPayload) => Promise<void> | void;
  private readonly flaggedCampaigns = new Set<string>();

  constructor(options: TtlMonitorOptions = {}) {
    this.rpcUrl =
      options.rpcUrl ||
      process.env.SOROBAN_RPC_URL ||
      'https://soroban-testnet.stellar.org';
    this.thresholdLedgers =
      options.thresholdLedgers ?? DEFAULT_LOW_TTL_THRESHOLD_LEDGERS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.onAlert = options.onAlert;
  }

  isFlaggedExpiringSoon(campaignId: string): boolean {
    return this.flaggedCampaigns.has(campaignId);
  }

  getFlaggedCampaignIds(): string[] {
    return Array.from(this.flaggedCampaigns);
  }

  async queryLedgerEntries(keys: string[]): Promise<{
    latestLedger: number;
    entriesByKey: Map<string, RpcLedgerEntry>;
  }> {
    if (keys.length === 0) {
      return { latestLedger: 0, entriesByKey: new Map() };
    }

    const res = await this.fetchFn(this.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'ttl-monitor',
        method: 'getLedgerEntries',
        params: { keys },
      }),
    });

    if (!res.ok) {
      throw new Error(`Soroban RPC getLedgerEntries HTTP ${res.status}`);
    }

    const payload = (await res.json()) as GetLedgerEntriesRpcResponse;
    if (payload.error) {
      throw new Error(
        `Soroban RPC getLedgerEntries error: ${payload.error.message || 'Unknown error'}`,
      );
    }

    const latestLedger = payload.result?.latestLedger ?? 0;
    const entriesByKey = new Map<string, RpcLedgerEntry>();
    for (const entry of payload.result?.entries ?? []) {
      entriesByKey.set(entry.key, entry);
    }

    return { latestLedger, entriesByKey };
  }

  async checkTargets(targets: MonitoredContractTarget[]): Promise<TtlStatusRecord[]> {
    if (targets.length === 0) {
      return [];
    }

    const { latestLedger, entriesByKey } = await this.queryLedgerEntries(
      targets.map((t) => t.ledgerKeyXdr),
    );

    const results: TtlStatusRecord[] = [];

    for (const target of targets) {
      const entry = entriesByKey.get(target.ledgerKeyXdr);
      const liveUntilLedgerSeq = entry?.liveUntilLedgerSeq ?? 0;
      const remainingLedgers = Math.max(0, liveUntilLedgerSeq - latestLedger);
      const isExpiringSoon = remainingLedgers < this.thresholdLedgers;

      let alertDispatched = false;
      let cleared = false;

      if (isExpiringSoon) {
        const alreadyFlagged = this.flaggedCampaigns.has(target.campaignId);
        this.flaggedCampaigns.add(target.campaignId);
        if (!alreadyFlagged && this.onAlert) {
          const estimatedHoursRemaining = Number(
            ((remainingLedgers * SECONDS_PER_LEDGER) / 3600).toFixed(2),
          );
          await this.onAlert({
            event: 'contract.ttl_expiring_soon',
            campaignId: target.campaignId,
            onChainId: target.onChainId,
            advertiserAddress: target.advertiserAddress,
            organizationId: target.organizationId ?? null,
            remainingLedgers,
            estimatedHoursRemaining,
            liveUntilLedgerSeq,
            latestLedger,
            recommendedAction: 'extend_ttl',
          });
          alertDispatched = true;
        }
      } else if (this.flaggedCampaigns.has(target.campaignId)) {
        this.flaggedCampaigns.delete(target.campaignId);
        cleared = true;
      }

      results.push({
        campaignId: target.campaignId,
        onChainId: target.onChainId,
        remainingLedgers,
        liveUntilLedgerSeq,
        latestLedger,
        warning: isExpiringSoon ? 'EXPIRING_SOON' : null,
        alertDispatched,
        cleared,
      });
    }

    return results;
  }
}
