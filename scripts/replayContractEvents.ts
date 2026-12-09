#!/usr/bin/env ts-node
/**
 * Historical Soroban contract event replay CLI.
 * Usage: npm run soroban:replay -- --from-ledger=1234567 [--to-ledger=1235000] [--batch-size=100] [--dry-run]
 */

export interface ReplayOptions {
  fromLedger: number;
  toLedger?: number;
  batchSize: number;
  rpcUrl: string;
  contractId?: string;
  dryRun: boolean;
}

export interface LedgerBatch {
  startLedger: number;
  endLedger: number;
}

export interface SorobanEvent {
  id: string;
  ledger: number;
  type?: string;
  contractId?: string;
  topic?: unknown[];
  value?: unknown;
}

export function parseReplayArgs(argv: string[]): ReplayOptions {
  let fromLedger = NaN;
  let toLedger: number | undefined;
  let batchSize = 100;
  let rpcUrl = process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
  let contractId = process.env.SOROBAN_CONTRACT_ID;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--from-ledger=')) fromLedger = Number(arg.split('=')[1]);
    else if (arg === '--from-ledger') fromLedger = Number(argv[++i]);
    else if (arg.startsWith('--to-ledger=')) toLedger = Number(arg.split('=')[1]);
    else if (arg === '--to-ledger') toLedger = Number(argv[++i]);
    else if (arg.startsWith('--batch-size=')) batchSize = Number(arg.split('=')[1]);
    else if (arg === '--batch-size') batchSize = Number(argv[++i]);
    else if (arg.startsWith('--rpc-url=')) rpcUrl = arg.slice('--rpc-url='.length);
    else if (arg === '--rpc-url') rpcUrl = argv[++i];
    else if (arg.startsWith('--contract-id=')) contractId = arg.slice('--contract-id='.length);
    else if (arg === '--contract-id') contractId = argv[++i];
    else if (arg === '--dry-run') dryRun = true;
  }

  if (!Number.isInteger(fromLedger) || fromLedger <= 0) {
    throw new Error('Missing or invalid --from-ledger=<positive integer>');
  }
  if (toLedger !== undefined && (!Number.isInteger(toLedger) || toLedger < fromLedger)) {
    throw new Error('Invalid --to-ledger: must be an integer >= --from-ledger');
  }
  if (!Number.isInteger(batchSize) || batchSize <= 0 || batchSize > 1000) {
    throw new Error('Invalid --batch-size: must be between 1 and 1000');
  }

  return { fromLedger, toLedger, batchSize, rpcUrl, contractId, dryRun };
}

export function buildLedgerBatches(fromLedger: number, toLedger: number, batchSize = 100): LedgerBatch[] {
  if (toLedger < fromLedger) return [];
  const batches: LedgerBatch[] = [];
  for (let start = fromLedger; start <= toLedger; start += batchSize) {
    batches.push({
      startLedger: start,
      endLedger: Math.min(toLedger, start + batchSize - 1),
    });
  }
  return batches;
}

export function renderProgressBar(completed: number, total: number, ingested: number, width = 24): string {
  const safeTotal = Math.max(1, total);
  const ratio = Math.min(1, Math.max(0, completed / safeTotal));
  const filled = Math.round(ratio * width);
  const bar = '#'.repeat(filled) + '-'.repeat(width - filled);
  const pct = Math.round(ratio * 100);
  return `[${bar}] ${pct}% (${completed}/${total} batches, ${ingested} events)`;
}

export async function fetchLatestLedger(rpcUrl: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }),
  });
  if (!res.ok) throw new Error(`Soroban RPC getLatestLedger failed: HTTP ${res.status}`);
  const body = (await res.json()) as { result?: { sequence?: number }; error?: { message?: string } };
  if (body.error) throw new Error(`Soroban RPC error: ${body.error.message || 'unknown'}`);
  const seq = Number(body.result?.sequence);
  if (!Number.isInteger(seq) || seq <= 0) throw new Error('Invalid latest ledger sequence from Soroban RPC');
  return seq;
}

export async function fetchEventsBatch(
  rpcUrl: string,
  batch: LedgerBatch,
  contractId?: string,
  fetchImpl: typeof fetch = fetch
): Promise<SorobanEvent[]> {
  const filters = contractId ? [{ type: 'contract', contractIds: [contractId] }] : [];
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getEvents',
      params: {
        startLedger: batch.startLedger,
        filters,
        pagination: { limit: 1000 },
      },
    }),
  });
  if (!res.ok) throw new Error(`Soroban RPC getEvents failed: HTTP ${res.status}`);
  const body = (await res.json()) as { result?: { events?: SorobanEvent[] }; error?: { message?: string } };
  if (body.error) throw new Error(`Soroban RPC error: ${body.error.message || 'unknown'}`);
  const events = body.result?.events || [];
  return events.filter((ev) => Number(ev.ledger) >= batch.startLedger && Number(ev.ledger) <= batch.endLedger);
}

export async function replayContractEvents(
  opts: ReplayOptions,
  deps?: {
    fetchImpl?: typeof fetch;
    ingestEvent?: (event: SorobanEvent) => Promise<boolean>;
    onProgress?: (line: string) => void;
  }
) {
  const fetchImpl = deps?.fetchImpl || fetch;
  const seenEventIds = new Set<string>();
  const ingestEvent =
    deps?.ingestEvent ||
    (async (ev: SorobanEvent) => {
      if (opts.dryRun) return true;
      return Boolean(ev.id);
    });
  const onProgress = deps?.onProgress || ((line: string) => process.stdout.write(`\r${line}`));

  const tipLedger = opts.toLedger ?? (await fetchLatestLedger(opts.rpcUrl, fetchImpl));
  const batches = buildLedgerBatches(opts.fromLedger, tipLedger, opts.batchSize);

  let fetchedTotal = 0;
  let ingestedTotal = 0;
  let skippedDuplicates = 0;

  for (let idx = 0; idx < batches.length; idx++) {
    const events = await fetchEventsBatch(opts.rpcUrl, batches[idx], opts.contractId, fetchImpl);
    fetchedTotal += events.length;
    for (const ev of events) {
      if (!ev.id || seenEventIds.has(ev.id)) {
        skippedDuplicates += 1;
        continue;
      }
      seenEventIds.add(ev.id);
      const inserted = await ingestEvent(ev);
      if (inserted) ingestedTotal += 1;
      else skippedDuplicates += 1;
    }
    onProgress(renderProgressBar(idx + 1, batches.length, ingestedTotal));
  }

  return {
    fromLedger: opts.fromLedger,
    toLedger: tipLedger,
    batchesProcessed: batches.length,
    fetchedTotal,
    ingestedTotal,
    skippedDuplicates,
    dryRun: opts.dryRun,
  };
}

if (require.main === module) {
  const opts = parseReplayArgs(process.argv.slice(2));
  replayContractEvents(opts)
    .then((summary) => {
      process.stdout.write('\n' + JSON.stringify(summary, null, 2) + '\n');
    })
    .catch((err) => {
      console.error('[soroban:replay] Failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
