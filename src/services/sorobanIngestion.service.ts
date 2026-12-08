export type SorobanContractEventType =
  | 'campaign_created'
  | 'campaign_funded'
  | 'conversion_logged'
  | 'commission_paid'
  | 'refund_escrow';

export interface MockSorobanRpcEvent {
  id: string;
  ledger: number;
  txHash: string;
  type: SorobanContractEventType;
  payload: Record<string, unknown>;
}

export interface SorobanRpcEventsClient {
  getEvents(params: { startLedger: number; limit?: number }): Promise<{
    events: MockSorobanRpcEvent[];
    latestLedger: number;
  }>;
}

export interface CampaignStateRecord {
  onChainId: string;
  title: string;
  advertiserAddress: string;
  budget: number;
  commissionRate: number;
  totalConversions: number;
  totalPaidOut: number;
  status: 'ACTIVE' | 'REFUNDED';
}

export interface IngestionStore {
  createCampaign(record: CampaignStateRecord): Promise<void>;
  getCampaign(onChainId: string): Promise<CampaignStateRecord | null>;
  updateCampaign(onChainId: string, patch: Partial<CampaignStateRecord>): Promise<void>;
  hasProcessedTx(txHash: string): Promise<boolean>;
  markProcessedTx(txHash: string): Promise<void>;
}

export interface IngestionBatchResult {
  processedCount: number;
  skippedDuplicates: number;
  failedCount: number;
  retriedCount: number;
  latestLedger: number;
  errors: Array<{ eventId: string; type: string; message: string }>;
}

export class SorobanEventIngestor {
  private readonly rpcClient: SorobanRpcEventsClient;
  private readonly store: IngestionStore;
  private readonly maxRetries: number;

  constructor(
    rpcClient: SorobanRpcEventsClient,
    store: IngestionStore,
    options: { maxRetries?: number } = {},
  ) {
    this.rpcClient = rpcClient;
    this.store = store;
    this.maxRetries = options.maxRetries ?? 2;
  }

  async ingestFromLedger(startLedger: number): Promise<IngestionBatchResult> {
    const response = await this.rpcClient.getEvents({ startLedger });
    let processedCount = 0;
    let skippedDuplicates = 0;
    let failedCount = 0;
    let retriedCount = 0;
    const errors: Array<{ eventId: string; type: string; message: string }> = [];

    for (const event of response.events) {
      if (await this.store.hasProcessedTx(event.txHash)) {
        skippedDuplicates += 1;
        continue;
      }

      let attempt = 0;
      let succeeded = false;
      let lastError = 'Unknown ingestion error';

      while (attempt <= this.maxRetries && !succeeded) {
        try {
          await this.applyEvent(event);
          await this.store.markProcessedTx(event.txHash);
          succeeded = true;
          processedCount += 1;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
          attempt += 1;
          if (attempt <= this.maxRetries) {
            retriedCount += 1;
          }
        }
      }

      if (!succeeded) {
        failedCount += 1;
        errors.push({
          eventId: event.id,
          type: event.type,
          message: lastError,
        });
      }
    }

    return {
      processedCount,
      skippedDuplicates,
      failedCount,
      retriedCount,
      latestLedger: response.latestLedger,
      errors,
    };
  }

  private async applyEvent(event: MockSorobanRpcEvent): Promise<void> {
    const p = event.payload;
    const onChainId = String(p.onChainId ?? '');
    if (!onChainId) {
      throw new Error(`Event ${event.id} missing required onChainId`);
    }

    switch (event.type) {
      case 'campaign_created': {
        await this.store.createCampaign({
          onChainId,
          title: String(p.title ?? 'Untitled Campaign'),
          advertiserAddress: String(p.advertiserAddress ?? ''),
          budget: Number(p.initialBudget ?? 0),
          commissionRate: Number(p.commissionRate ?? 10),
          totalConversions: 0,
          totalPaidOut: 0,
          status: 'ACTIVE',
        });
        return;
      }
      case 'campaign_funded': {
        const existing = await this.store.getCampaign(onChainId);
        if (!existing) throw new Error(`Campaign not found: ${onChainId}`);
        const amount = Number(p.amount ?? 0);
        await this.store.updateCampaign(onChainId, {
          budget: Number((existing.budget + amount).toFixed(7)),
        });
        return;
      }
      case 'conversion_logged': {
        const existing = await this.store.getCampaign(onChainId);
        if (!existing) throw new Error(`Campaign not found: ${onChainId}`);
        await this.store.updateCampaign(onChainId, {
          totalConversions: existing.totalConversions + 1,
        });
        return;
      }
      case 'commission_paid': {
        const existing = await this.store.getCampaign(onChainId);
        if (!existing) throw new Error(`Campaign not found: ${onChainId}`);
        const amount = Number(p.amount ?? 0);
        await this.store.updateCampaign(onChainId, {
          budget: Number(Math.max(0, existing.budget - amount).toFixed(7)),
          totalPaidOut: Number((existing.totalPaidOut + amount).toFixed(7)),
        });
        return;
      }
      case 'refund_escrow': {
        const existing = await this.store.getCampaign(onChainId);
        if (!existing) throw new Error(`Campaign not found: ${onChainId}`);
        const refundAmount = Number(p.amount ?? existing.budget);
        await this.store.updateCampaign(onChainId, {
          budget: Number(Math.max(0, existing.budget - refundAmount).toFixed(7)),
          status: 'REFUNDED',
        });
        return;
      }
    }
  }
}
