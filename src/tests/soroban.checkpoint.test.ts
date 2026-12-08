import assert from 'assert';
import {
  LedgerCheckpointRecord,
  LedgerCheckpointStore,
  LedgerCheckpointTransaction,
  SorobanLedgerCheckpointer,
} from '../services/soroban.service';

class InMemoryCheckpointStore implements LedgerCheckpointStore {
  private readonly records = new Map<string, LedgerCheckpointRecord>();

  async findCheckpoint(streamKey: string): Promise<LedgerCheckpointRecord | null> {
    const rec = this.records.get(streamKey);
    return rec ? { ...rec } : null;
  }

  async runInTransaction<T>(
    fn: (tx: LedgerCheckpointTransaction) => Promise<T>,
  ): Promise<T> {
    const snapshot = new Map<string, LedgerCheckpointRecord>();
    for (const [k, v] of this.records.entries()) {
      snapshot.set(k, { ...v });
    }

    const tx: LedgerCheckpointTransaction = {
      findCheckpoint: async (streamKey: string) => {
        const rec = snapshot.get(streamKey);
        return rec ? { ...rec } : null;
      },
      upsertCheckpoint: async (streamKey: string, lastLedgerSequence: number) => {
        const record: LedgerCheckpointRecord = {
          streamKey,
          lastLedgerSequence,
          updatedAt: new Date(),
        };
        snapshot.set(streamKey, record);
        return { ...record };
      },
    };

    const result = await fn(tx);
    // Commit snapshot only if fn succeeded
    this.records.clear();
    for (const [k, v] of snapshot.entries()) {
      this.records.set(k, v);
    }
    return result;
  }
}

async function runTests() {
  console.log('Running Soroban ledger sequence checkpointing tests...');

  const store = new InMemoryCheckpointStore();
  let latestLedgerCalls = 0;
  const rpcClient = {
    getLatestLedger: async () => {
      latestLedgerCalls += 1;
      return { sequence: 540100 };
    },
  };

  const checkpointer = new SorobanLedgerCheckpointer(rpcClient, store);
  const streamKey = 'soroban:testnet:campaign-events';

  // Test 1: Zero-checkpoint startup queries latest ledger from RPC
  const initialStart = await checkpointer.resolveStartLedger(streamKey);
  assert.strictEqual(initialStart.resumedFromCheckpoint, false);
  assert.strictEqual(initialStart.checkpointSequence, null);
  assert.strictEqual(initialStart.startLedger, 540100);
  assert.strictEqual(latestLedgerCalls, 1);

  // Test 2: Monotonic advancement across consecutive ledger blocks
  const processedEvents: Array<{ ledger: number; id: string }> = [];
  const r1 = await checkpointer.processLedgerBlock(
    streamKey,
    { ledgerSequence: 540100, events: [{ id: 'ev-1' }] },
    async (events, ledger) => {
      for (const e of events) processedEvents.push({ ledger, id: e.id });
    },
  );
  assert.strictEqual(r1.processed, true);
  assert.strictEqual(r1.lastLedgerSequence, 540100);

  const r2 = await checkpointer.processLedgerBlock(
    streamKey,
    { ledgerSequence: 540101, events: [{ id: 'ev-2' }, { id: 'ev-3' }] },
    async (events, ledger) => {
      for (const e of events) processedEvents.push({ ledger, id: e.id });
    },
  );
  assert.strictEqual(r2.processed, true);
  assert.strictEqual(r2.lastLedgerSequence, 540101);
  assert.strictEqual(processedEvents.length, 3);

  // Test 3: Duplicate and stale ledger blocks are skipped without re-running handler
  const dup = await checkpointer.processLedgerBlock(
    streamKey,
    { ledgerSequence: 540101, events: [{ id: 'dup' }] },
    async () => {
      throw new Error('Handler must not execute for duplicate ledger');
    },
  );
  assert.strictEqual(dup.processed, false);
  assert.strictEqual(dup.skippedReason, 'STALE_OR_DUPLICATE_LEDGER');
  assert.strictEqual(dup.lastLedgerSequence, 540101);

  const stale = await checkpointer.processLedgerBlock(
    streamKey,
    { ledgerSequence: 540099, events: [{ id: 'stale' }] },
    async () => {
      throw new Error('Handler must not execute for stale ledger');
    },
  );
  assert.strictEqual(stale.processed, false);
  assert.strictEqual(stale.skippedReason, 'STALE_OR_DUPLICATE_LEDGER');
  assert.strictEqual(stale.lastLedgerSequence, 540101);

  // Test 4: Atomic rollback on handler error preserves previous checkpoint
  let threw = false;
  try {
    await checkpointer.processLedgerBlock(
      streamKey,
      { ledgerSequence: 540102, events: [{ id: 'boom' }] },
      async () => {
        throw new Error('Simulated DB write failure');
      },
    );
  } catch {
    threw = true;
  }
  assert.strictEqual(threw, true);
  const afterFailure = await checkpointer.getCheckpoint(streamKey);
  assert.strictEqual(afterFailure?.lastLedgerSequence, 540101);

  // Test 5: Restart resumes seamlessly from stored checkpoint + 1 without querying RPC
  const restartedCheckpointer = new SorobanLedgerCheckpointer(rpcClient, store);
  const resumedStart = await restartedCheckpointer.resolveStartLedger(streamKey);
  assert.strictEqual(resumedStart.resumedFromCheckpoint, true);
  assert.strictEqual(resumedStart.checkpointSequence, 540101);
  assert.strictEqual(resumedStart.startLedger, 540102);
  assert.strictEqual(latestLedgerCalls, 1, 'Should not call getLatestLedger when checkpoint exists');

  // Test 6: Invalid inputs rejected cleanly
  let emptyKeyFailed = false;
  try {
    await checkpointer.resolveStartLedger('   ');
  } catch {
    emptyKeyFailed = true;
  }
  assert.strictEqual(emptyKeyFailed, true);

  console.log('✔ All 6 Soroban ledger checkpointing tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
