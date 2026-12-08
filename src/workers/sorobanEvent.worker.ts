import { SorobanContractEvent, SorobanEventListener } from '../services/soroban.service';

export interface SorobanWorkerConfig {
  rpcUrl?: string;
  contractId?: string;
  startLedger?: number;
  pollIntervalMs?: number;
  onEvent?: (event: SorobanContractEvent) => Promise<void> | void;
}

export function createSorobanEventWorker(config: SorobanWorkerConfig = {}): SorobanEventListener {
  const rpcUrl = config.rpcUrl ?? process.env.SOROBAN_RPC_URL ?? 'https://soroban-testnet.stellar.org';
  const contractId = config.contractId ?? process.env.STORM_CONTRACT_ID ?? '';
  const startLedger = config.startLedger ?? Number(process.env.SOROBAN_START_LEDGER ?? 1);
  const pollIntervalMs = config.pollIntervalMs ?? Number(process.env.SOROBAN_POLL_INTERVAL_MS ?? 3000);

  const listener = new SorobanEventListener({
    rpcUrl,
    contractId,
    startLedger,
    pollIntervalMs,
  });

  listener.on('connected', (info: { rpcUrl: string; contractId: string }) => {
    console.log(`[SorobanWorker] Connected to ${info.rpcUrl} for contract ${info.contractId}`);
  });

  listener.on('reconnecting', (info: { attempt: number; delayMs: number; error: string }) => {
    console.warn(
      `[SorobanWorker] Reconnecting (attempt=${info.attempt}, delayMs=${info.delayMs}): ${info.error}`
    );
  });

  listener.on('contractEvent', (event: SorobanContractEvent) => {
    if (config.onEvent) {
      void Promise.resolve(config.onEvent(event)).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[SorobanWorker] Handler error for event ${event.id}: ${message}`);
      });
    }
  });

  return listener;
}

if (require.main === module) {
  const worker = createSorobanEventWorker();
  worker.start();

  const shutdown = () => {
    console.log('[SorobanWorker] Shutting down gracefully...');
    worker.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
