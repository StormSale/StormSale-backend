import assert from 'node:assert/strict';
import { ClickEventBuffer, BufferedClickEvent } from '../buffers/click.buffer';

async function run() {
  const batches: BufferedClickEvent[][] = [];
  const buffer = new ClickEventBuffer({
    maxBatchSize: 200,
    flushIntervalMs: 0,
    registerShutdownHooks: false,
    writer: async (batch) => {
      batches.push(batch);
    },
  });

  // Enqueue 250 events: 200 should flush automatically in 1 batch, 50 remain pending
  for (let i = 0; i < 250; i += 1) {
    buffer.enqueue({
      campaignId: 'camp-1',
      affiliateWallet: 'gabc',
      ipHash: `hash-${i}`,
      subId: null,
    });
  }
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 200);
  assert.equal(buffer.pendingCount(), 50);

  // Graceful shutdown flushes remaining 50 clicks with zero drops
  const drained = await buffer.shutdown();
  assert.equal(drained, 50);
  assert.equal(buffer.pendingCount(), 0);
  assert.equal(batches.length, 2);
  assert.equal(batches[1].length, 50);

  // 250 clicks written in 2 DB ops (>99% reduction vs 250 individual INSERTs)
  const stats = buffer.getStats();
  assert.equal(stats.totalEnqueued, 250);
  assert.equal(stats.totalFlushed, 250);
  assert.equal(stats.flushCount, 2);

  console.log('click-buffer.test.ts: ALL assertions PASSED (250 clicks -> 2 batch writes)');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
