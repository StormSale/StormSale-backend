import { EventEmitter } from 'events';

export interface SorobanContractEvent {
  id: string;
  type: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  topic: string[];
  value: unknown;
  txHash?: string;
}

export interface SorobanRpcGetEventsResponse {
  result?: {
    events?: SorobanContractEvent[];
    latestLedger?: number;
  };
  error?: {
    code: number;
    message: string;
  };
}

export interface SorobanEventListenerOptions {
  rpcUrl: string;
  contractId: string;
  startLedger?: number;
  pollIntervalMs?: number;
  initialReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  backoffMultiplier?: number;
  maxSeenIds?: number;
  fetchImpl?: typeof fetch;
}

export class SorobanEventListener extends EventEmitter {
  private readonly rpcUrl: string;
  private readonly contractId: string;
  private readonly pollIntervalMs: number;
  private readonly initialReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly backoffMultiplier: number;
  private readonly maxSeenIds: number;
  private readonly fetchImpl: typeof fetch;

  private cursorLedger: number;
  private running = false;
  private connected = false;
  private consecutiveFailures = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly seenEventIds = new Set<string>();

  constructor(options: SorobanEventListenerOptions) {
    super();
    if (!options.rpcUrl) {
      throw new Error('SorobanEventListener requires a valid rpcUrl');
    }
    if (!options.contractId) {
      throw new Error('SorobanEventListener requires a valid contractId');
    }
    this.rpcUrl = options.rpcUrl;
    this.contractId = options.contractId;
    this.cursorLedger = options.startLedger ?? 1;
    this.pollIntervalMs = options.pollIntervalMs ?? 3000;
    this.initialReconnectDelayMs = options.initialReconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 30000;
    this.backoffMultiplier = options.backoffMultiplier ?? 2;
    this.maxSeenIds = options.maxSeenIds ?? 5000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isRunning(): boolean {
    return this.running;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getCursorLedger(): number {
    return this.cursorLedger;
  }

  computeBackoffDelayMs(attempt: number): number {
    const exp = Math.max(0, attempt - 1);
    const delay = this.initialReconnectDelayMs * Math.pow(this.backoffMultiplier, exp);
    return Math.min(this.maxReconnectDelayMs, Math.round(delay));
  }

  async pollOnce(): Promise<SorobanContractEvent[]> {
    const payload = {
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'getEvents',
      params: {
        startLedger: this.cursorLedger,
        filters: [
          {
            type: 'contract',
            contractIds: [this.contractId],
          },
        ],
        pagination: { limit: 100 },
      },
    };

    const res = await this.fetchImpl(this.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`Soroban RPC HTTP ${res.status}`);
    }

    const body = (await res.json()) as SorobanRpcGetEventsResponse;
    if (body.error) {
      throw new Error(`Soroban RPC error ${body.error.code}: ${body.error.message}`);
    }

    if (!this.connected) {
      this.connected = true;
      this.consecutiveFailures = 0;
      this.emit('connected', { rpcUrl: this.rpcUrl, contractId: this.contractId });
    }

    const rawEvents = body.result?.events ?? [];
    const emitted: SorobanContractEvent[] = [];

    for (const evt of rawEvents) {
      if (evt.contractId !== this.contractId) continue;
      if (this.seenEventIds.has(evt.id)) continue;

      this.seenEventIds.add(evt.id);
      if (this.seenEventIds.size > this.maxSeenIds) {
        const oldest = this.seenEventIds.values().next().value;
        if (oldest) this.seenEventIds.delete(oldest);
      }

      if (evt.ledger >= this.cursorLedger) {
        this.cursorLedger = evt.ledger + 1;
      }
      emitted.push(evt);
      this.emit('contractEvent', evt);
    }

    if (typeof body.result?.latestLedger === 'number' && body.result.latestLedger >= this.cursorLedger) {
      this.cursorLedger = body.result.latestLedger + 1;
    }

    return emitted;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.connected) {
      this.connected = false;
      this.emit('disconnected', { reason: 'stopped' });
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.loop();
    }, delayMs);
    this.timer.unref();
  }

  private async loop(): Promise<void> {
    if (!this.running) return;
    try {
      await this.pollOnce();
      this.consecutiveFailures = 0;
      this.scheduleNext(this.pollIntervalMs);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (this.connected) {
        this.connected = false;
        this.emit('disconnected', { reason: error.message });
      }
      this.consecutiveFailures += 1;
      const delayMs = this.computeBackoffDelayMs(this.consecutiveFailures);
      this.emit('reconnecting', {
        attempt: this.consecutiveFailures,
        delayMs,
        error: error.message,
      });
      if (this.listenerCount('error') > 0) {
        this.emit('error', error);
      }
      this.scheduleNext(delayMs);
    }
  }
}
