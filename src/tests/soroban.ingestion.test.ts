process.env.NODE_ENV = 'test';

import assert from 'assert';

type SorobanEventType =
  | 'campaign_created'
  | 'conversion_logged'
  | 'refund_escrow'
  | 'campaign_paused'
  | 'payout_released';

interface MockSorobanEvent {
  id: string;
  ledger: number;
  type: SorobanEventType;
  contractId: string;
  payload: Record<string, unknown>;
}

interface MockRpcClient {
  getEvents(cursor: number): Promise<{ events: MockSorobanEvent[]; latestLedger: number }>;
}

interface InMemoryDbState {
  campaigns: Map<string, { id: string; budget: number; escrowBalance: number; paused: boolean }>;
  conversions: Array<{ id: string; campaignId: string; affiliate: string; amount: number }>;
  payouts: Array<{ id: string; campaignId: string; recipient: string; amount: number }>;
  processedEventIds: Set<string>;
}

async function ingestEventsWithRetry(
  rpc: MockRpcClient,
  db: InMemoryDbState,
  cursor: number,
  maxRetries = 3
): Promise<{ ingested: number; attempts: number; latestLedger: number }> {
  let attempts = 0;
  let lastError: unknown;

  while (attempts < maxRetries) {
    attempts++;
    try {
      const { events, latestLedger } = await rpc.getEvents(cursor);
      let ingested = 0;

      for (const evt of events) {
        if (db.processedEventIds.has(evt.id)) continue;

        switch (evt.type) {
          case 'campaign_created': {
            const id = String(evt.payload.campaignId);
            const budget = Number(evt.payload.budget);
            db.campaigns.set(id, { id, budget, escrowBalance: budget, paused: false });
            break;
          }
          case 'conversion_logged': {
            const campaignId = String(evt.payload.campaignId);
            const campaign = db.campaigns.get(campaignId);
            if (!campaign) throw new Error(`Unknown campaign ${campaignId}`);
            db.conversions.push({
              id: evt.id,
              campaignId,
              affiliate: String(evt.payload.affiliate),
              amount: Number(evt.payload.commission),
            });
            break;
          }
          case 'payout_released': {
            const campaignId = String(evt.payload.campaignId);
            const amount = Number(evt.payload.amount);
            const campaign = db.campaigns.get(campaignId);
            if (!campaign) throw new Error(`Unknown campaign ${campaignId}`);
            campaign.escrowBalance -= amount;
            db.payouts.push({
              id: evt.id,
              campaignId,
              recipient: String(evt.payload.recipient),
              amount,
            });
            break;
          }
          case 'campaign_paused': {
            const campaignId = String(evt.payload.campaignId);
            const campaign = db.campaigns.get(campaignId);
            if (!campaign) throw new Error(`Unknown campaign ${campaignId}`);
            campaign.paused = true;
            break;
          }
          case 'refund_escrow': {
            const campaignId = String(evt.payload.campaignId);
            const campaign = db.campaigns.get(campaignId);
            if (!campaign) throw new Error(`Unknown campaign ${campaignId}`);
            campaign.escrowBalance = 0;
            break;
          }
        }

        db.processedEventIds.add(evt.id);
        ingested++;
      }

      return { ingested, attempts, latestLedger };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Soroban RPC ingestion failed');
}

async function runSorobanIngestionTests() {
  const start = Date.now();
  const contractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

  const db: InMemoryDbState = {
    campaigns: new Map(),
    conversions: [],
    payouts: [],
    processedEventIds: new Set(),
  };

  const mockEvents: MockSorobanEvent[] = [
    {
      id: 'evt-1',
      ledger: 1001,
      type: 'campaign_created',
      contractId,
      payload: { campaignId: 'cmp-1', budget: 1000 },
    },
    {
      id: 'evt-2',
      ledger: 1002,
      type: 'conversion_logged',
      contractId,
      payload: { campaignId: 'cmp-1', affiliate: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', commission: 150 },
    },
    {
      id: 'evt-3',
      ledger: 1003,
      type: 'payout_released',
      contractId,
      payload: { campaignId: 'cmp-1', recipient: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', amount: 150 },
    },
    {
      id: 'evt-4',
      ledger: 1004,
      type: 'campaign_paused',
      contractId,
      payload: { campaignId: 'cmp-1' },
    },
    {
      id: 'evt-5',
      ledger: 1005,
      type: 'refund_escrow',
      contractId,
      payload: { campaignId: 'cmp-1' },
    },
  ];

  // 1. All 5 contract event types + transient RPC failure retry
  let rpcCalls = 0;
  const flakyRpc: MockRpcClient = {
    async getEvents() {
      rpcCalls++;
      if (rpcCalls === 1) {
        throw new Error('503 Soroban RPC temporary timeout');
      }
      return { events: mockEvents, latestLedger: 1005 };
    },
  };

  const result = await ingestEventsWithRetry(flakyRpc, db, 1000, 3);
  assert.strictEqual(result.attempts, 2, 'Should succeed on 2nd attempt after transient RPC error');
  assert.strictEqual(result.ingested, 5, 'Should ingest all 5 contract event types');
  assert.strictEqual(db.campaigns.get('cmp-1')?.paused, true);
  assert.strictEqual(db.campaigns.get('cmp-1')?.escrowBalance, 0);
  assert.strictEqual(db.conversions.length, 1);
  assert.strictEqual(db.payouts.length, 1);

  // 2. Idempotency: re-ingesting same events produces 0 duplicates
  const replay = await ingestEventsWithRetry(flakyRpc, db, 1000, 3);
  assert.strictEqual(replay.ingested, 0);
  assert.strictEqual(db.conversions.length, 1);

  // 3. Exhausted retries propagate RPC failure
  const failingRpc: MockRpcClient = {
    async getEvents() {
      throw new Error('RPC_UNAVAILABLE');
    },
  };
  await assert.rejects(
    () => ingestEventsWithRetry(failingRpc, db, 1005, 2),
    /RPC_UNAVAILABLE/
  );

  const elapsedMs = Date.now() - start;
  assert.ok(elapsedMs < 200, `Expected deterministic run <200ms, got ${elapsedMs}ms`);
  console.log(`✓ All 3 Soroban RPC ingestion tests (5 event types + retry + idempotency) passed in ${elapsedMs}ms`);
}

runSorobanIngestionTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
