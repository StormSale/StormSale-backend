import assert from 'assert';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import {
  createMetricsHandler,
  createMetricsMiddleware,
  MetricsRegistry,
} from '../middlewares/metrics.middleware';

async function runMetricsTests(): Promise<void> {
  const registry = new MetricsRegistry();
  registry.setPrismaActiveConnections(4);

  const app = express();
  app.use(createMetricsMiddleware(registry));
  app.get('/health', (_req, res) => res.status(200).json({ status: 'OK' }));
  app.get('/metrics', createMetricsHandler(registry, () => 'secret-metrics-token'));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthorized without bearer token
    const unauth = await fetch(`${baseUrl}/metrics`);
    assert.strictEqual(unauth.status, 401);

    // 2. Hit /health twice to populate counter and histogram
    await fetch(`${baseUrl}/health`);
    await fetch(`${baseUrl}/health`);

    // 3. Authorized scrape returns Prometheus text exposition format
    const res = await fetch(`${baseUrl}/metrics`, {
      headers: { Authorization: 'Bearer secret-metrics-token' },
    });
    assert.strictEqual(res.status, 200);
    const ct = res.headers.get('content-type') || '';
    assert.ok(ct.includes('text/plain') && ct.includes('version=0.0.4'), `Unexpected content-type: ${ct}`);
    const body = await res.text();

    assert.ok(body.includes('# TYPE http_requests_total counter'));
    assert.ok(body.includes('http_requests_total{method="GET",route="/health",status_code="200"} 2'));
    assert.ok(body.includes('# TYPE http_request_duration_seconds histogram'));
    assert.ok(body.includes('http_request_duration_seconds_bucket{method="GET",route="/health",le="+Inf"} 2'));
    assert.ok(body.includes('http_request_duration_seconds_count{method="GET",route="/health"} 2'));
    assert.ok(body.includes('prisma_active_connections 4'));

    // 4. Verify < 1ms per-request recording overhead
    const benchReg = new MetricsRegistry();
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < 1000; i++) {
      benchReg.recordRequest('GET', '/api/campaigns', 200, 0.012);
    }
    const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / 1000;
    assert.ok(avgMs < 1, `Expected <1ms overhead per request, got ${avgMs}ms`);

    console.log('✔ All 6/6 Prometheus /metrics tests passed!');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runMetricsTests().catch((err) => {
  console.error('Metrics tests failed:', err);
  process.exit(1);
});
