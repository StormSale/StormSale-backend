process.env.NODE_ENV = 'test';

import assert from 'assert';
import { SorobanContractEvent, SorobanEventListener } from '../services/soroban.service';

async function run() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';

  await test('pollOnce filters by contractId, deduplicates events, and advances cursor', async () => {
    let callCount = 0;
    const mockFetch = (async () => {
      callCount++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            latestLedger: 105,
            events: [
              {
                id: 'evt-1',
                type: 'contract',
                ledger: 101,
                ledgerClosedAt: '2026-12-08T00:00:00Z',
                contractId: CONTRACT_ID,
                topic: ['conversion_logged'],
                value: { amount: '100' },
              },
              {
                id: 'evt-other',
                type: 'contract',
                ledger: 102,
                ledgerClosedAt: '2026-12-08T00:00:05Z',
                contractId: 'CDIFFCONTRACT0000000000000000000000000000000000000000000',
                topic: ['ignored'],
                value: {},
              },
            ],
          },
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const received: SorobanContractEvent[] = [];
    const listener = new SorobanEventListener({
      rpcUrl: 'https://mock-rpc.local',
      contractId: CONTRACT_ID,
      startLedger: 100,
      fetchImpl: mockFetch,
    });
    listener.on('contractEvent', (e: SorobanContractEvent) => received.push(e));

    const first = await listener.pollOnce();
    assert.strictEqual(first.length, 1);
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].id, 'evt-1');
    assert.strictEqual(listener.getCursorLedger(), 106);

    // Second poll with same event ID must deduplicate
    const second = await listener.pollOnce();
    assert.strictEqual(second.length, 0);
    assert.strictEqual(callCount, 2);
  });

  await test('computeBackoffDelayMs grows exponentially and caps at maxReconnectDelayMs', () => {
    const listener = new SorobanEventListener({
      rpcUrl: 'https://mock-rpc.local',
      contractId: CONTRACT_ID,
      initialReconnectDelayMs: 500,
      maxReconnectDelayMs: 2500,
      backoffMultiplier: 2,
    });
    assert.strictEqual(listener.computeBackoffDelayMs(1), 500);
    assert.strictEqual(listener.computeBackoffDelayMs(2), 1000);
    assert.strictEqual(listener.computeBackoffDelayMs(3), 2000);
    assert.strictEqual(listener.computeBackoffDelayMs(4), 2500);
  });

  await test('auto-reconnects after transient network blips without crashing process', async () => {
    let attempts = 0;
    const mockFetch = (async () => {
      attempts++;
      if (attempts <= 2) {
        throw new Error('ECONNRESET');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            latestLedger: 200,
            events: [
              {
                id: 'evt-recovered',
                type: 'contract',
                ledger: 200,
                ledgerClosedAt: '2026-12-08T00:01:00Z',
                contractId: CONTRACT_ID,
                topic: ['campaign_funded'],
                value: { budget: '500' },
              },
            ],
          },
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const reconnects: Array<{ attempt: number; delayMs: number }> = [];
    const received: SorobanContractEvent[] = [];

    const listener = new SorobanEventListener({
      rpcUrl: 'https://mock-rpc.local',
      contractId: CONTRACT_ID,
      startLedger: 199,
      pollIntervalMs: 20,
      initialReconnectDelayMs: 15,
      maxReconnectDelayMs: 60,
      fetchImpl: mockFetch,
    });

    listener.on('reconnecting', (info: { attempt: number; delayMs: number }) => reconnects.push(info));
    listener.on('contractEvent', (evt: SorobanContractEvent) => received.push(evt));

    listener.start();
    await new Promise((resolve) => setTimeout(resolve, 140));
    listener.stop();

    assert.ok(reconnects.length >= 2, 'Expected at least 2 reconnect attempts');
    assert.strictEqual(reconnects[0].attempt, 1);
    assert.strictEqual(reconnects[1].attempt, 2);
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].id, 'evt-recovered');
    assert.strictEqual(listener.isRunning(), false);
  });

  console.log(`\n✅ SorobanEventListener tests passed: ${passed}/${passed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
