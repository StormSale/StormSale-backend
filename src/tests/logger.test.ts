import assert from 'assert';
import express from 'express';
import http from 'http';
import {
  StructuredLogger,
  parseLogLevel,
  requestContextStorage,
} from '../utils/logger';
import {
  requestIdMiddleware,
  type RequestWithId,
} from '../middlewares/requestId.middleware';

async function runTests() {
  console.log('Running Structured JSON Logger & Correlation ID tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('emits valid JSON with timestamp, level, message, and requestId', async () => {
    const lines: string[] = [];
    const log = new StructuredLogger({
      level: 'debug',
      format: 'json',
      write: (line) => lines.push(line),
    });

    requestContextStorage.run({ requestId: 'corr-123' }, () => {
      log.info('campaign created', { campaignId: 'cmp_1', email: 'user@example.com' });
    });

    assert.strictEqual(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.strictEqual(parsed.level, 'info');
    assert.strictEqual(parsed.message, 'campaign created');
    assert.strictEqual(parsed.requestId, 'corr-123');
    assert.strictEqual(parsed.meta.campaignId, 'cmp_1');
    assert.strictEqual(parsed.meta.email, '[REDACTED]');
    assert.ok(Date.parse(parsed.timestamp) > 0);
  });

  await test('respects configurable log levels (debug, info, warn, error)', async () => {
    const lines: string[] = [];
    const log = new StructuredLogger({
      level: 'warn',
      format: 'json',
      write: (line) => lines.push(line),
    });

    log.debug('ignored debug');
    log.info('ignored info');
    log.warn('kept warn');
    log.error('kept error', new Error('db timeout'));

    assert.strictEqual(lines.length, 2);
    assert.strictEqual(JSON.parse(lines[0]).level, 'warn');
    const errLog = JSON.parse(lines[1]);
    assert.strictEqual(errLog.level, 'error');
    assert.strictEqual(errLog.error.name, 'Error');
    assert.strictEqual(errLog.error.message, 'db timeout');
    assert.ok(Array.isArray(errLog.error.stack) && errLog.error.stack.length > 0);
    assert.strictEqual(parseLogLevel('DEBUG'), 'debug');
    assert.strictEqual(parseLogLevel('invalid'), 'info');
  });

  await test('supports pretty human-readable output in development mode', async () => {
    const lines: string[] = [];
    const log = new StructuredLogger({
      level: 'info',
      format: 'pretty',
      write: (line) => lines.push(line),
    });

    log.info('dev boot', { port: 3001 });
    assert.strictEqual(lines.length, 1);
    assert.ok(lines[0].includes('INFO (system): dev boot'));
  });

  await test('requestIdMiddleware injects and propagates x-request-id into async context', async () => {
    const captured: string[] = [];
    const log = new StructuredLogger({
      level: 'info',
      format: 'json',
      write: (line) => captured.push(line),
    });

    const app = express();
    app.use(requestIdMiddleware);
    app.get('/trace', (req: RequestWithId, res) => {
      log.info('inside route');
      res.status(200).json({ requestId: req.requestId });
    });

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };

    try {
      const r1 = await fetch(`http://127.0.0.1:${addr.port}/trace`);
      const headerId = r1.headers.get('x-request-id');
      const body1 = (await r1.json()) as { requestId: string };
      assert.ok(headerId && headerId.length >= 16);
      assert.strictEqual(body1.requestId, headerId);
      assert.strictEqual(JSON.parse(captured[0]).requestId, headerId);

      const r2 = await fetch(`http://127.0.0.1:${addr.port}/trace`, {
        headers: { 'x-request-id': 'upstream-trace-999' },
      });
      assert.strictEqual(r2.headers.get('x-request-id'), 'upstream-trace-999');
      assert.strictEqual(JSON.parse(captured[1]).requestId, 'upstream-trace-999');
    } finally {
      server.close();
    }
  });

  console.log(`✔ All ${passed}/${passed} Structured JSON Logger tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
