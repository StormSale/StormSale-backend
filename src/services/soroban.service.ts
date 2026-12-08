export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 60_000;
export const DEFAULT_HTTP_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_WS_RECONNECT_INTERVAL_MS = 10_000;

export type StreamTransportMode = 'stopped' | 'websocket' | 'http_polling';

export interface SorobanRawEvent {
  id: string;
  ledger: number;
  topic: string[];
  value: unknown;
}

export interface SorobanWebSocketConnection {
  onMessage(handler: (event: SorobanRawEvent) => void): void;
  onClose(handler: (reason?: string) => void): void;
  onError(handler: (error: Error) => void): void;
  close(): void;
}

export interface SorobanWebSocketFactory {
  connect(startLedger: number): Promise<SorobanWebSocketConnection>;
}

export interface SorobanHttpEventsClient {
  getEvents(params: { startLedger: number }): Promise<{
    events: SorobanRawEvent[];
    latestLedger: number;
  }>;
}

export interface EventStreamOptions {
  startLedger: number;
  heartbeatTimeoutMs?: number;
  pollIntervalMs?: number;
  reconnectIntervalMs?: number;
  onEvent: (event: SorobanRawEvent) => Promise<void> | void;
  onModeChange?: (mode: StreamTransportMode, reason: string) => void;
}

/**
 * Manages Soroban contract event ingestion with WebSocket primary transport,
 * 60s heartbeat staleness detection, automatic 5s HTTP `getEvents` fallback polling,
 * background WebSocket reconnection, and event-ID deduplication across handoffs.
 */
export class SorobanEventStreamManager {
  private readonly wsFactory: SorobanWebSocketFactory;
  private readonly httpClient: SorobanHttpEventsClient;
  private readonly heartbeatTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly reconnectIntervalMs: number;
  private readonly onEvent: (event: SorobanRawEvent) => Promise<void> | void;
  private readonly onModeChange?: (mode: StreamTransportMode, reason: string) => void;

  private mode: StreamTransportMode = 'stopped';
  private wsConn: SorobanWebSocketConnection | null = null;
  private lastMessageAt = 0;
  private cursorLedger: number;
  private readonly seenEventIds = new Set<string>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(
    wsFactory: SorobanWebSocketFactory,
    httpClient: SorobanHttpEventsClient,
    options: EventStreamOptions,
  ) {
    this.wsFactory = wsFactory;
    this.httpClient = httpClient;
    this.cursorLedger = options.startLedger;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_HTTP_POLL_INTERVAL_MS;
    this.reconnectIntervalMs = options.reconnectIntervalMs ?? DEFAULT_WS_RECONNECT_INTERVAL_MS;
    this.onEvent = options.onEvent;
    this.onModeChange = options.onModeChange;
  }

  getMode(): StreamTransportMode {
    return this.mode;
  }

  getCursorLedger(): number {
    return this.cursorLedger;
  }

  async start(): Promise<void> {
    this.stopped = false;
    try {
      await this.attachWebSocket();
    } catch {
      this.enterHttpFallback('initial_ws_connect_failed');
    }
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.wsConn) {
      this.wsConn.close();
      this.wsConn = null;
    }
    this.setMode('stopped', 'manual_stop');
  }

  private setMode(next: StreamTransportMode, reason: string): void {
    if (this.mode !== next) {
      this.mode = next;
      if (this.onModeChange) {
        this.onModeChange(next, reason);
      }
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reconnectTimer) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async ingestEvent(event: SorobanRawEvent): Promise<void> {
    if (this.seenEventIds.has(event.id)) {
      return;
    }
    this.seenEventIds.add(event.id);
    if (event.ledger > this.cursorLedger) {
      this.cursorLedger = event.ledger;
    }
    await this.onEvent(event);
  }

  private async attachWebSocket(): Promise<void> {
    const conn = await this.wsFactory.connect(this.cursorLedger);
    if (this.stopped) {
      conn.close();
      return;
    }

    this.clearTimers();
    this.wsConn = conn;
    this.lastMessageAt = Date.now();
    this.setMode('websocket', 'ws_connected');

    conn.onMessage((event) => {
      this.lastMessageAt = Date.now();
      void this.ingestEvent(event);
    });

    conn.onClose((reason) => {
      if (!this.stopped && this.mode === 'websocket') {
        this.enterHttpFallback(reason || 'ws_closed');
      }
    });

    conn.onError(() => {
      if (!this.stopped && this.mode === 'websocket') {
        this.enterHttpFallback('ws_error');
      }
    });

    const checkInterval = Math.max(10, Math.floor(this.heartbeatTimeoutMs / 3));
    this.heartbeatTimer = setInterval(() => {
      if (this.mode === 'websocket' && Date.now() - this.lastMessageAt >= this.heartbeatTimeoutMs) {
        if (this.wsConn) {
          this.wsConn.close();
          this.wsConn = null;
        }
        this.enterHttpFallback('ws_heartbeat_timeout');
      }
    }, checkInterval);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  private enterHttpFallback(reason: string): void {
    if (this.stopped) return;
    this.clearTimers();
    if (this.wsConn) {
      this.wsConn.close();
      this.wsConn = null;
    }
    this.setMode('http_polling', reason);

    // Poll immediately on failover so zero events are missed
    void this.pollOnce();

    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
    if (typeof this.pollTimer.unref === 'function') {
      this.pollTimer.unref();
    }

    this.reconnectTimer = setInterval(() => {
      void this.tryReconnectWebSocket();
    }, this.reconnectIntervalMs);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  async pollOnce(): Promise<number> {
    if (this.stopped) return 0;
    const response = await this.httpClient.getEvents({ startLedger: this.cursorLedger });
    let ingested = 0;
    for (const ev of response.events) {
      if (!this.seenEventIds.has(ev.id)) {
        await this.ingestEvent(ev);
        ingested += 1;
      }
    }
    if (response.latestLedger > this.cursorLedger) {
      this.cursorLedger = response.latestLedger;
    }
    return ingested;
  }

  private async tryReconnectWebSocket(): Promise<void> {
    if (this.stopped || this.mode === 'websocket') return;
    try {
      await this.attachWebSocket();
    } catch {
      // Remain in HTTP polling mode until next reconnect interval
    }
  }
}
