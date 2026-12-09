import assert from 'assert';
import {
  ContractEventRecord,
  ProcessedEventStore,
  SorobanEventDeduplicator,
} from '../services/soroban.service';

class InMemoryUniqueEventStore implements ProcessedEventStore {
  private readonly keys = new Set<string>();

  async exists(txHash: string, eventIndex: number): Promise<boolean> {
    return this.keys.has(`${txHash}:${eventIndex}`);
  }

  async record(event: ContractEventRecord): Promise<void> {
    const k = `${event.txHash}:${event.eventIndex}`;
    if (this.keys.has(k)) {
      const err: any = new Error('Unique constraint failed');
      err.code = 'P2002';
      throw err;
    }
    this.keys.add(k);
  }
}

async function run() {
  let passed = 0;
  const logs: string[] = [];
  const store = new InMemoryUniqueEventStore();
  const dedup = new SorobanEventDeduplicator(store, (m) => logs.push(m));

  const ev: ContractEventRecord = {
    txHash: '0xabc123def456',
    eventIndex: 0,
    onChainId: '42',
    eventType: 'conversion_logged',
  };

  let balanceCredits = 0;
  const r1 = await dedup.processIdempotently(ev, async () => {
    balanceCredits += 100;
    return balanceCredits;
  });
  assert.strictEqual(r1.processed, true);
  assert.strictEqual(balanceCredits, 100);
  passed++;

  const r2 = await dedup.processIdempotently(ev, async () => {
    balanceCredits += 100;
    return balanceCredits;
  });
  assert.strictEqual(r2.processed, false);
  assert.strictEqual(balanceCredits, 100);
  assert.strictEqual(logs.length, 1);
  assert.ok(logs[0].includes('Skipping duplicate event'));
  passed++;

  const r3 = await dedup.processIdempotently({ ...ev, eventIndex: 1 }, async () => {
    balanceCredits += 50;
    return balanceCredits;
  });
  assert.strictEqual(r3.processed, true);
  assert.strictEqual(balanceCredits, 150);
  passed++;

  const raceStore: ProcessedEventStore = {
    async exists() { return false; },
    async record() {
      const err: any = new Error('Unique constraint failed');
      err.code = 'P2002';
      throw err;
    },
  };
  const raceDedup = new SorobanEventDeduplicator(raceStore, (m) => logs.push(m));
  const r4 = await raceDedup.processIdempotently(ev, async () => {
    balanceCredits += 999;
  });
  assert.strictEqual(r4.processed, false);
  assert.strictEqual(balanceCredits, 150);
  passed++;

  console.log(`✔ soroban.dedup.test.ts: ${passed}/4 tests passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
