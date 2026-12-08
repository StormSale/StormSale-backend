import assert from 'assert';
import express from 'express';
import http from 'http';
import {
  createMetricsBundle,
  createMetricsMiddleware,
  createMetricsHandler,
  setPrismaActiveConnections,
  isInternalIp,
} from '../middlewares/metrics.middleware';

async function runTests() {
  console.log('Running Prometheus Metrics Middleware tests...');
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  await test('records http_requests_total, http_request_duration_seconds, and prisma_active_connections', async () => {
    const bundle = createMetricsBundle(false);
    setPrismaActiveConnections(4, bundle);

    const app = express();
    app.use(createMetricsMiddleware(bundle));
    app.get('/items/:id', (_req, res) => res.status(200).json({ ok: true }));
    app.get('/metrics', createMetricsHandler(bundle, () => undefined));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const r1 = await fetch(`${base}/items/42`);
      assert.strictEqual(r1.status, 200);

      const mRes = await fetch(`${base}/metrics`);
      assert.strictEqual(mRes.status, 200);
      assert.ok((mRes.headers.get('content-type') || '').includes('text/plain'));
      const text = await mRes.text();
      assert.ok(text.includes('http_requests_total{method="GET",route="/items/:id",status_code="200"} 1'));
      assert.ok(text.includes('http_request_duration_seconds_bucket{'));
      assert.ok(text.includes('http_request_duration_seconds_count{method="GET",route="/items/:id",status_code="200"} 1'));
      assert.ok(text.includes('prisma_active_connections 4'));
    } finally {
      server.close();
    }
  });

  await test('enforces Bearer token when METRICS_TOKEN is configured', async () => {
    const bundle = createMetricsBundle(false);
    const app = express();
    app.get('/metrics', createMetricsHandler(bundle, () => 'secret-metrics-token'));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/metrics`;

    try {
      const unauth = await fetch(url);
      assert.strictEqual(unauth.status, 401);

      const bad = await fetch(url, { headers: { Authorization: 'Bearer wrong' } });
      assert.strictEqual(bad.status, 401);

      const ok = await fetch(url, { headers: { Authorization: 'Bearer secret-metrics-token' } });
      assert.strictEqual(ok.status, 200);
    } finally {
      server.close();
    }
  });

  await test('blocks external IPs when METRICS_TOKEN is unset and allows private/loopback IPs', async () => {
    assert.strictEqual(isInternalIp('127.0.0.1'), true);
    assert.strictEqual(isInternalIp('::ffff:127.0.0.1'), true);
    assert.strictEqual(isInternalIp('10.0.0.5'), true);
    assert.strictEqual(isInternalIp('172.16.4.2'), true);
    assert.strictEqual(isInternalIp('192.168.1.10'), true);
    assert.strictEqual(isInternalIp('203.0.113.42'), false);

    const bundle = createMetricsBundle(false);
    const app = express();
    app.get('/metrics', createMetricsHandler(bundle, () => undefined));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const url = `http://127.0.0.1:${addr.port}/metrics`;

    try {
      const ext = await fetch(url, { headers: { 'x-forwarded-for': '203.0.113.42' } });
      assert.strictEqual(ext.status, 403);
    } finally {
      server.close();
    }
  });

  console.log(`✔ All ${passed}/${passed} Prometheus Metrics Middleware tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
