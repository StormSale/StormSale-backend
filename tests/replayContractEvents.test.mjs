import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const rawTs = fs.readFileSync(new URL('../scripts/replayContractEvents.ts', import.meta.url), 'utf8');
const js = rawTs
  .replace(/^#!.*\n/, '')
  .replace(/export interface [\s\S]*?\n\}\n/g, '')
  .replace(/: number \| undefined/g, '')
  .replace(/\?: (?:string|number|typeof fetch)/g, '')
  .replace(/: (?:string\[\]|ReplayOptions|LedgerBatch\[\]|LedgerBatch|SorobanEvent\[\]|SorobanEvent|typeof fetch|string|number|boolean)/g, '')
  .replace(/: Promise<[^>]+>/g, '')
  .replace(/\(await res\.json\(\)\)[^\n]+/g, 'await res.json();')
  .replace(/deps\?: \{[\s\S]*?\n  \}/g, 'deps')
  .replace(/new Set<string>\(\)/g, 'new Set()')
  .replace(/export (async )?function /g, '$1function ')
  .replace(/if \(require\.main === module\)[\s\S]*$/, '')
  + '\nmodule.exports = { parseReplayArgs, buildLedgerBatches, renderProgressBar, replayContractEvents };';

const mod = { exports: {} };
vm.runInNewContext(js, { module: mod, exports: mod.exports, process, console, fetch });
const { parseReplayArgs, buildLedgerBatches, renderProgressBar, replayContractEvents } = mod.exports;

test('parseReplayArgs parses --from-ledger and defaults batchSize to 100', () => {
  const opts = parseReplayArgs(['--from-ledger=1234567', '--dry-run']);
  assert.equal(opts.fromLedger, 1234567);
  assert.equal(opts.batchSize, 100);
  assert.equal(opts.dryRun, true);
  assert.throws(() => parseReplayArgs([]), /--from-ledger/);
});

test('buildLedgerBatches splits ranges cleanly into 100-ledger chunks', () => {
  const batches = buildLedgerBatches(1000, 1250, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(batches)), [
    { startLedger: 1000, endLedger: 1099 },
    { startLedger: 1100, endLedger: 1199 },
    { startLedger: 1200, endLedger: 1250 },
  ]);
});

test('renderProgressBar formats percentage, batch count, and event count', () => {
  const bar = renderProgressBar(2, 4, 42, 10);
  assert.equal(bar, '[#####-----] 50% (2/4 batches, 42 events)');
});

test('replayContractEvents queries RPC in batches and enforces idempotency', async () => {
  const progress = [];
  const mockFetch = async (_url, init) => {
    const req = JSON.parse(init.body);
    if (req.method === 'getLatestLedger') {
      return { ok: true, json: async () => ({ result: { sequence: 1150 } }) };
    }
    const start = req.params.startLedger;
    const events =
      start === 1000
        ? [
            { id: 'ev-1', ledger: 1005 },
            { id: 'ev-1', ledger: 1005 },
            { id: 'ev-2', ledger: 1050 },
          ]
        : [
            { id: 'ev-2', ledger: 1102 },
            { id: 'ev-3', ledger: 1120 },
          ];
    return { ok: true, json: async () => ({ result: { events } }) };
  };

  const summary = await replayContractEvents(
    { fromLedger: 1000, batchSize: 100, rpcUrl: 'http://mock.rpc', dryRun: false },
    {
      fetchImpl: mockFetch,
      ingestEvent: async () => true,
      onProgress: (line) => progress.push(line),
    }
  );
  assert.equal(summary.batchesProcessed, 2);
  assert.equal(summary.ingestedTotal, 3);
  assert.equal(summary.skippedDuplicates, 2);
  assert.equal(progress.length, 2);
});
