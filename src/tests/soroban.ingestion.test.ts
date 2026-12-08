import assert from 'assert';
import {
  CampaignStateRecord,
  IngestionStore,
  MockSorobanRpcEvent,
  SorobanEventIngestor,
} from '../services/sorobanIngestion.service';

class InMemoryIngestionStore implements IngestionStore {
  public readonly campaigns = new Map<string, CampaignStateRecord>();
  public readonly processedTxs = new Set<string>();
  public failNextUpdates = 0;

  async createCampaign(record: CampaignStateRecord): Promise<void> {
    this.campaigns.set(record.onChainId, { ...record });
  }

  async getCampaign(onChainId: string): Promise<CampaignStateRecord | null> {
    const rec = this.campaigns.get(onChainId);
    return rec ? { ...rec } : null;
  }

  async updateCampaign(onChainId: string, patch: Partial<CampaignStateRecord>): Promise<void> {
    if (this.failNextUpdates > 0) {
      this.failNextUpdates -= 1;
      throw new Error('Transient database lock');
    }
    const existing = this.campaigns.get(onChainId);
    if (!existing) {
      throw new Error(`Campaign not found: ${onChainId}`);
    }
    this.campaigns.set(onChainId, { ...existing, ...patch });
  }

  async hasProcessedTx(txHash: string): Promise<boolean> {
    return this.processedTxs.has(txHash);
  }

  async markProcessedTx(txHash: string): Promise<void> {
    this.processedTxs.add(txHash);
  }
}

async function runTests() {
  const started = Date.now();
  console.log('Running mocked Soroban RPC event stream ingestion test suite...');

  const store = new InMemoryIngestionStore();

  const simulatedEvents: MockSorobanRpcEvent[] = [
    {
      id: 'ev-1',
      ledger: 610001,
      txHash: 'tx-create-001',
      type: 'campaign_created',
      payload: {
        onChainId: 'CAMP-001',
        title: 'Launch Wave Campaign',
        advertiserAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
        initialBudget: 500,
        commissionRate: 12,
      },
    },
    {
      id: 'ev-2',
      ledger: 610002,
      txHash: 'tx-fund-002',
      type: 'campaign_funded',
      payload: { onChainId: 'CAMP-001', amount: 250 },
    },
    {
      id: 'ev-3',
      ledger: 610003,
      txHash: 'tx-conv-003',
      type: 'conversion_logged',
      payload: { onChainId: 'CAMP-001', affiliate: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ' },
    },
    {
      id: 'ev-4',
      ledger: 610004,
      txHash: 'tx-paid-004',
      type: 'commission_paid',
      payload: { onChainId: 'CAMP-001', amount: 60 },
    },
    {
      id: 'ev-5',
      ledger: 610005,
      txHash: 'tx-refund-005',
      type: 'refund_escrow',
      payload: { onChainId: 'CAMP-001', amount: 690 },
    },
  ];

  // Inject 1 transient failure so retry logic is exercised on campaign_funded
  store.failNextUpdates = 1;

  const mockRpcClient = {
    getEvents: async () => ({
      events: simulatedEvents,
      latestLedger: 610005,
    }),
  };

  const ingestor = new SorobanEventIngestor(mockRpcClient, store, { maxRetries: 2 });

  // Test 1: All 5 contract event types ingested accurately with transient retry recovery
  const result = await ingestor.ingestFromLedger(610000);
  assert.strictEqual(result.processedCount, 5);
  assert.strictEqual(result.skippedDuplicates, 0);
  assert.strictEqual(result.failedCount, 0);
  assert.strictEqual(result.retriedCount, 1, 'Expected 1 retry on transient DB lock');
  assert.strictEqual(result.latestLedger, 610005);

  const campaign = await store.getCampaign('CAMP-001');
  assert.ok(campaign, 'Campaign must exist after ingestion');
  assert.strictEqual(campaign.totalConversions, 1);
  assert.strictEqual(campaign.totalPaidOut, 60);
  assert.strictEqual(campaign.budget, 0);
  assert.strictEqual(campaign.status, 'REFUNDED');

  // Test 2: Re-ingesting the same batch is idempotent via txHash deduplication
  const replay = await ingestor.ingestFromLedger(610000);
  assert.strictEqual(replay.processedCount, 0);
  assert.strictEqual(replay.skippedDuplicates, 5);
  assert.strictEqual(replay.failedCount, 0);

  // Test 3: Persistent failure is retried maxRetries times and recorded without crashing batch
  const errorRpcClient = {
    getEvents: async () => ({
      events: [
        {
          id: 'ev-bad-1',
          ledger: 610010,
          txHash: 'tx-bad-001',
          type: 'conversion_logged' as const,
          payload: { onChainId: 'NON_EXISTENT_CAMPAIGN' },
        },
      ],
      latestLedger: 610010,
    }),
  };
  const errorIngestor = new SorobanEventIngestor(errorRpcClient, store, { maxRetries: 2 });
  const errResult = await errorIngestor.ingestFromLedger(610006);
  assert.strictEqual(errResult.processedCount, 0);
  assert.strictEqual(errResult.failedCount, 1);
  assert.strictEqual(errResult.retriedCount, 2);
  assert.strictEqual(errResult.errors.length, 1);
  assert.ok(errResult.errors[0].message.includes('Campaign not found'));

  // Test 4: Deterministic execution under 200ms
  const elapsedMs = Date.now() - started;
  assert.ok(elapsedMs < 200, `Expected deterministic suite < 200ms, took ${elapsedMs}ms`);

  console.log(`✔ All 4 mocked Soroban RPC ingestion tests (5 event types + retry + dedup) passed in ${elapsedMs}ms!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
