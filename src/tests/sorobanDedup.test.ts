import assert from 'assert';
import { SorobanService } from '../services/soroban.service';

async function runTests() {
  console.log('Running Soroban Transaction Hash Deduplication tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('processes a new (txHash, eventIndex) exactly once and skips duplicates', async () => {
    const debugLogs: string[] = [];
    const service = new SorobanService((msg) => debugLogs.push(msg));

    let sideEffects = 0;
    const event = {
      txHash: 'a1b2c3d4e5f60001',
      eventIndex: 0,
      onChainId: 'cmp-93',
      eventType: 'conversion_logged',
    };

    const first = await service.processEventIdempotently(event, () => {
      sideEffects += 1;
      return 'credited';
    });
    assert.strictEqual(first.processed, true);
    assert.strictEqual(first.skippedDuplicate, false);
    assert.strictEqual(first.result, 'credited');
    assert.strictEqual(sideEffects, 1);

    const second = await service.processEventIdempotently(event, () => {
      sideEffects += 1;
      return 'credited-again';
    });
    assert.strictEqual(second.processed, false);
    assert.strictEqual(second.skippedDuplicate, true);
    assert.strictEqual(sideEffects, 1);
    assert.strictEqual(debugLogs.length, 1);
    assert.ok(debugLogs[0].includes('Skipping duplicate Soroban event'));
  });

  await test('allows distinct eventIndex values within the same txHash', async () => {
    const service = new SorobanService();
    let count = 0;

    const r0 = await service.processEventIdempotently(
      { txHash: 'multi-event-tx-93', eventIndex: 0, onChainId: 'cmp-93', eventType: 'conversion_logged' },
      () => ++count,
    );
    const r1 = await service.processEventIdempotently(
      { txHash: 'multi-event-tx-93', eventIndex: 1, onChainId: 'cmp-93', eventType: 'commission_paid' },
      () => ++count,
    );

    assert.strictEqual(r0.processed, true);
    assert.strictEqual(r1.processed, true);
    assert.strictEqual(count, 2);
  });

  await test('unique constraint rejects direct duplicate inserts', async () => {
    const service = new SorobanService();
    const descriptor = {
      txHash: 'direct-insert-tx-93',
      eventIndex: 2,
      onChainId: 'cmp-93',
      eventType: 'campaign_funded',
    };

    await service.recordProcessedEvent(descriptor);
    assert.strictEqual(await service.isEventProcessed('direct-insert-tx-93', 2), true);

    await assert.rejects(
      () => service.recordProcessedEvent(descriptor),
      (err: unknown) =>
        typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002',
    );
  });

  await test('rejects empty txHash', async () => {
    const service = new SorobanService();
    await assert.rejects(
      () =>
        service.processEventIdempotently(
          { txHash: '   ', eventIndex: 0, onChainId: 'cmp-93', eventType: 'test' },
          () => 'nope',
        ),
      /non-empty txHash/,
    );
  });

  console.log(`✔ All ${passed}/${passed} Soroban Deduplication tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
