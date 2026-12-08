import assert from 'assert';
import {
  DEFAULT_HEARTBEAT_TIMEOUT_MS,
  DEFAULT_HTTP_POLL_INTERVAL_MS,
  SorobanEventStreamManager,
  SorobanRawEvent,
  SorobanWebSocketConnection,
  StreamTransportMode,
} from '../services/soroban.service';

class MockWebSocketConnection implements SorobanWebSocketConnection {
  private messageHandler: ((event: SorobanRawEvent) => void) | null = null;
  private closeHandler: ((reason?: string) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;
  public closed = false;

  onMessage(handler: (event: SorobanRawEvent) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (reason?: string) => void): void {
    this.closeHandler = handler;
  }

  onError(handler: (error: Error) => void): void {
    this.errorHandler = handler;
  }

  close(): void {
    this.closed = true;
  }

  emitMessage(event: SorobanRawEvent): void {
    if (!this.closed && this.messageHandler) {
      this.messageHandler(event);
    }
  }

  emitClose(reason = 'socket_drop'): void {
    this.closed = true;
    if (this.closeHandler) {
      this.closeHandler(reason);
    }
  }

  emitError(err: Error): void {
    if (this.errorHandler) {
      this.errorHandler(err);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTests() {
  console.log('Running Soroban WebSocket fallback HTTP polling tests...');

  assert.strictEqual(DEFAULT_HEARTBEAT_TIMEOUT_MS, 60_000);
  assert.strictEqual(DEFAULT_HTTP_POLL_INTERVAL_MS, 5_000);

  let connectAttempts = 0;
  let allowReconnect = false;
  let activeWs: MockWebSocketConnection | null = null;
  const received: SorobanRawEvent[] = [];
  const transitions: Array<{ mode: StreamTransportMode; reason: string }> = [];

  const wsFactory = {
    connect: async () => {
      connectAttempts += 1;
      if (connectAttempts > 1 && !allowReconnect) {
        throw new Error('WS endpoint temporarily unavailable');
      }
      activeWs = new MockWebSocketConnection();
      return activeWs;
    },
  };

  const httpClient = {
    getEvents: async () => ({
      latestLedger: 1003,
      events: [
        // ev-1 already seen on WS (must be deduplicated)
        { id: 'ev-1', ledger: 1001, topic: ['campaign_created'], value: { id: 'c1' } },
        // ev-2 missed during WS drop (must be ingested via HTTP fallback)
        { id: 'ev-2', ledger: 1002, topic: ['conversion_logged'], value: { id: 'conv1' } },
      ],
    }),
  };

  const manager = new SorobanEventStreamManager(wsFactory, httpClient, {
    startLedger: 1000,
    heartbeatTimeoutMs: 60,
    pollIntervalMs: 30,
    reconnectIntervalMs: 40,
    onEvent: (ev) => {
      received.push(ev);
    },
    onModeChange: (mode, reason) => {
      transitions.push({ mode, reason });
    },
  });

  // Test 1: Starts in WebSocket mode and ingests live WS events
  await manager.start();
  assert.strictEqual(manager.getMode(), 'websocket');
  assert.ok(activeWs !== null);
  (activeWs as MockWebSocketConnection).emitMessage({
    id: 'ev-1',
    ledger: 1001,
    topic: ['campaign_created'],
    value: { id: 'c1' },
  });
  await sleep(10);
  assert.strictEqual(received.length, 1);

  // Test 2: Heartbeat timeout automatically fails over to HTTP polling and ingests missed events without duplicates
  await sleep(95);
  assert.strictEqual(manager.getMode(), 'http_polling');
  assert.ok(transitions.some((t) => t.mode === 'http_polling' && t.reason === 'ws_heartbeat_timeout'));
  assert.deepStrictEqual(
    received.map((e) => e.id),
    ['ev-1', 'ev-2'],
    'ev-1 must not be duplicated and ev-2 must be recovered via HTTP polling',
  );
  assert.strictEqual(manager.getCursorLedger(), 1003);

  // Test 3: Background WebSocket reconnection seamlessly restores WebSocket mode
  allowReconnect = true;
  await sleep(80);
  assert.strictEqual(manager.getMode(), 'websocket');
  (activeWs as MockWebSocketConnection).emitMessage({
    id: 'ev-3',
    ledger: 1004,
    topic: ['commission_paid'],
    value: { amount: 25 },
  });
  await sleep(10);
  assert.deepStrictEqual(
    received.map((e) => e.id),
    ['ev-1', 'ev-2', 'ev-3'],
  );

  // Test 4: Explicit socket drop also fails over to HTTP polling immediately
  allowReconnect = false;
  (activeWs as MockWebSocketConnection).emitClose('network_reset');
  await sleep(15);
  assert.strictEqual(manager.getMode(), 'http_polling');

  // Test 5: Clean stop tears down timers and transport
  manager.stop();
  assert.strictEqual(manager.getMode(), 'stopped');

  console.log('✔ All 5 Soroban WebSocket fallback polling tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
