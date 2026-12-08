export interface ReplayEvent {
  id: string;
  ledger: number;
  contractId: string;
  topic: string[];
  value: unknown;
  txHash?: string;
}

export interface ReplayOptions {
  rpcUrl: string;
  contractId: string;
  fromLedger: number;
  toLedger?: number;
  batchSize?: number;
  fetchImpl?: typeof fetch;
  onEvent?: (event: ReplayEvent) => Promise<void> | void;
  onProgress?: (progress: ReplayProgress) => void;
}

export interface ReplayProgress {
  currentLedger: number;
  fromLedger: number;
  toLedger: number;
  percent: number;
  ingestedCount: number;
  duplicateCount: number;
}

export interface ReplaySummary {
  fromLedger: number;
  toLedger: number;
  batchesProcessed: number;
  ingestedCount: number;
  duplicateCount: number;
}

export function renderProgressBar(progress: ReplayProgress, width = 24): string {
  const clamped = Math.max(0, Math.min(100, progress.percent));
  const filled = Math.round((clamped / 100) * width);
  const bar = '#'.repeat(filled) + '-'.repeat(width - filled);
  return `[${bar}] ${clamped.toFixed(1)}% | ledger ${progress.currentLedger}/${progress.toLedger} | ingested=${progress.ingestedCount} skipped_dup=${progress.duplicateCount}`;
}

export function parseReplayArgs(argv: string[]): {
  fromLedger: number;
  toLedger?: number;
  batchSize: number;
  contractId: string;
  rpcUrl: string;
} {
  let fromLedger = 0;
  let toLedger: number | undefined;
  let batchSize = 100;
  let contractId = process.env.STORM_CONTRACT_ID ?? '';
  let rpcUrl = process.env.SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org';

  for (const arg of argv) {
    if (arg.startsWith('--from-ledger=')) {
      fromLedger = Number(arg.slice('--from-ledger='.length));
    } else if (arg.startsWith('--to-ledger=')) {
      toLedger = Number(arg.slice('--to-ledger='.length));
    } else if (arg.startsWith('--batch-size=')) {
      const parsed = Number(arg.slice('--batch-size='.length));
      if (!Number.isNaN(parsed) && parsed > 0) batchSize = parsed;
    } else if (arg.startsWith('--contract-id=')) {
      contractId = arg.slice('--contract-id='.length);
    } else if (arg.startsWith('--rpc-url=')) {
      rpcUrl = arg.slice('--rpc-url='.length);
    }
  }

  if (!Number.isInteger(fromLedger) || fromLedger <= 0) {
    throw new Error('Missing or invalid --from-ledger=<positive_integer>');
  }

  return { fromLedger, toLedger, batchSize, contractId, rpcUrl };
}

async function fetchLatestLedger(rpcUrl: string, fetchImpl: typeof fetch): Promise<number> {
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }),
  });
  if (!res.ok) {
    throw new Error(`getLatestLedger failed with HTTP ${res.status}`);
  }
  const body = (await res.json()) as { result?: { sequence?: number }; error?: { message: string } };
  if (body.error) {
    throw new Error(`Soroban RPC error: ${body.error.message}`);
  }
  if (typeof body.result?.sequence !== 'number') {
    throw new Error('Soroban RPC getLatestLedger did not return sequence');
  }
  return body.result.sequence;
}

export async function replayContractEvents(options: ReplayOptions): Promise<ReplaySummary> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const batchSize = Math.max(1, options.batchSize ?? 100);
  const toLedger = options.toLedger ?? (await fetchLatestLedger(options.rpcUrl, fetchImpl));

  if (toLedger < options.fromLedger) {
    throw new Error(`toLedger (${toLedger}) cannot be less than fromLedger (${options.fromLedger})`);
  }

  const seenKeys = new Set<string>();
  const totalLedgers = Math.max(1, toLedger - options.fromLedger + 1);
  let batchesProcessed = 0;
  let ingestedCount = 0;
  let duplicateCount = 0;

  for (let start = options.fromLedger; start <= toLedger; start += batchSize) {
    const end = Math.min(toLedger, start + batchSize - 1);
    const res = await fetchImpl(options.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: batchesProcessed + 2,
        method: 'getEvents',
        params: {
          startLedger: start,
          endLedger: end,
          filters: options.contractId
            ? [{ type: 'contract', contractIds: [options.contractId] }]
            : [{ type: 'contract' }],
          pagination: { limit: 1000 },
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`getEvents failed for ledgers ${start}-${end} with HTTP ${res.status}`);
    }

    const body = (await res.json()) as {
      result?: { events?: ReplayEvent[] };
      error?: { message: string };
    };
    if (body.error) {
      throw new Error(`Soroban RPC error on batch ${start}-${end}: ${body.error.message}`);
    }

    for (const evt of body.result?.events ?? []) {
      const dedupKey = evt.id || `${evt.txHash ?? 'tx'}:${evt.ledger}:${evt.topic.join(':')}`;
      if (seenKeys.has(dedupKey)) {
        duplicateCount++;
        continue;
      }
      seenKeys.add(dedupKey);
      if (options.onEvent) {
        await options.onEvent(evt);
      }
      ingestedCount++;
    }

    batchesProcessed++;
    const completed = end - options.fromLedger + 1;
    const progress: ReplayProgress = {
      currentLedger: end,
      fromLedger: options.fromLedger,
      toLedger,
      percent: Number(((completed / totalLedgers) * 100).toFixed(1)),
      ingestedCount,
      duplicateCount,
    };
    options.onProgress?.(progress);
  }

  return {
    fromLedger: options.fromLedger,
    toLedger,
    batchesProcessed,
    ingestedCount,
    duplicateCount,
  };
}
