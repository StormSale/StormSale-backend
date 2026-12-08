process.env.NODE_ENV = 'test';

import assert from 'assert';
import {
  parseReplayArgs,
  renderProgressBar,
  replayContractEvents,
  type ReplayEvent,
  type ReplayProgress,
} from '../services/sorobanReplay.service';

async function run() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  await test('parseReplayArgs validates --from-ledger and defaults batchSize to 100', () => {
    const parsed = parseReplayArgs(['--from-ledger=1234567', '--to-ledger=1234800']);
    assert.strictEqual(parsed.fromLedger, 1234567);
    assert.strictEqual(parsed.toLedger, 1234800);
    assert.strictEqual(parsed.batchSize, 100);
    assert.throws(() => parseReplayArgs([]), /--from-ledger/);
  });

  await test('replays in 100-ledger batches to tip, guards idempotency, and emits progress', async () => {
    const requestedRanges: Array<[number, number]> = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method: string;
        params?: { startLedger: number; endLedger: number };
      };
      if (body.method === 'getLatestLedger') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: { sequence: 1250 } }),
        } as unknown as Response;
      }

      const start = body.params?.startLedger ?? 0;
      const end = body.params?.endLedger ?? 0;
      requestedRanges.push([start, end]);

      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            events: [
              {
                id: `evt-${start}`,
                ledger: start,
                contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
                topic: ['conversion_logged'],
                value: { ledger: start },
              },
              {
                id: 'evt-dup-shared',
                ledger: start,
                contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
                topic: ['commission_paid'],
                value: {},
              },
            ],
          },
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const ingested: ReplayEvent[] = [];
    const progressEvents: ReplayProgress[] = [];

    const summary = await replayContractEvents({
      rpcUrl: 'https://mock-rpc.local',
      contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
      fromLedger: 1001,
      batchSize: 100,
      fetchImpl: mockFetch,
      onEvent: (evt) => {
        ingested.push(evt);
      },
      onProgress: (p) => {
        progressEvents.push(p);
      },
    });

    assert.deepStrictEqual(requestedRanges, [
      [1001, 1100],
      [1101, 1200],
      [1201, 1250],
    ]);
    assert.strictEqual(summary.batchesProcessed, 3);
    assert.strictEqual(summary.ingestedCount, 4); // 3 unique + 1 shared
    assert.strictEqual(summary.duplicateCount, 2); // 2 duplicate occurrences of evt-dup-shared
    assert.strictEqual(ingested.length, 4);
    assert.strictEqual(progressEvents[progressEvents.length - 1].percent, 100);

    const bar = renderProgressBar(progressEvents[progressEvents.length - 1]);
    assert.ok(bar.includes('100.0%'));
    assert.ok(bar.includes('ingested=4'));
  });

  console.log(`\n✅ Soroban event replay CLI tests passed: ${passed}/${passed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
