import assert from 'assert';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import { StructuredLogger } from '../utils/logger';
import { requestIdMiddleware, RequestWithId } from '../middlewares/requestId.middleware';

async function runLoggerTests(): Promise<void> {
  // 1. Production JSON output + log level filtering
  const prodLines: string[] = [];
  const prodLogger = new StructuredLogger({
    level: 'info',
    environment: 'production',
    sink: (line) => prodLines.push(line),
  });

  assert.strictEqual(prodLogger.debug('hidden debug'), null);
  prodLogger.info('server started', { port: 3000, email: 'user@example.com', token: 'secret123' });
  assert.strictEqual(prodLines.length, 1);
  const parsed = JSON.parse(prodLines[0]);
  assert.strictEqual(parsed.level, 'info');
  assert.strictEqual(parsed.message, 'server started');
  assert.strictEqual(parsed.requestId, 'no-request-id');
  assert.strictEqual(parsed.meta.email, '[REDACTED]');
  assert.strictEqual(parsed.meta.token, '[REDACTED]');
  assert.strictEqual(parsed.meta.port, 3000);

  // 2. Error logs include parsed stack traces without raw customer PII
  const errLines: string[] = [];
  const errLogger = new StructuredLogger({
    level: 'debug',
    environment: 'production',
    sink: (line) => errLines.push(line),
  });
  errLogger.error('payment failed for alice@example.com', new Error('failed for bob@example.com'), {
    password: 'super-secret-password',
  });
  const errParsed = JSON.parse(errLines[0]);
  assert.strictEqual(errParsed.level, 'error');
  assert.ok(!errParsed.message.includes('alice@example.com'));
  assert.ok(!errParsed.error.message.includes('bob@example.com'));
  assert.ok(Array.isArray(errParsed.error.stack) && errParsed.error.stack.length > 0);
  assert.strictEqual(errParsed.meta.password, '[REDACTED]');

  // 3. Development human-readable format
  const devLines: string[] = [];
  const devLogger = new StructuredLogger({
    level: 'debug',
    environment: 'development',
    sink: (line) => devLines.push(line),
  });
  devLogger.debug('dev check');
  assert.ok(devLines[0].includes('DEBUG'));
  assert.ok(devLines[0].includes('dev check'));

  // 4. Express requestIdMiddleware propagates x-request-id into AsyncLocalStorage logs
  const httpLines: string[] = [];
  const reqLogger = new StructuredLogger({
    level: 'info',
    environment: 'production',
    sink: (line) => httpLines.push(line),
  });
  const app = express();
  app.use(requestIdMiddleware);
  app.get('/ping', (req: RequestWithId, res) => {
    reqLogger.info('ping handled');
    res.status(200).json({ requestId: req.requestId });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    // Generated UUID when header omitted
    const r1 = await fetch(`http://127.0.0.1:${port}/ping`);
    const id1 = r1.headers.get('x-request-id');
    assert.ok(id1 && id1.length >= 16);
    const log1 = JSON.parse(httpLines[0]);
    assert.strictEqual(log1.requestId, id1);

    // Preserved incoming x-request-id
    const r2 = await fetch(`http://127.0.0.1:${port}/ping`, {
      headers: { 'x-request-id': 'corr-trace-410b' },
    });
    assert.strictEqual(r2.headers.get('x-request-id'), 'corr-trace-410b');
    const log2 = JSON.parse(httpLines[1]);
    assert.strictEqual(log2.requestId, 'corr-trace-410b');

    console.log('✔ All 5/5 structured JSON logger & requestId tests passed!');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runLoggerTests().catch((err) => {
  console.error('Logger tests failed:', err);
  process.exit(1);
});
