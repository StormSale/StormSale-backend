import assert from 'assert';
import http from 'http';
import { AddressInfo } from 'net';
import { app } from '../app';
import { WebhookService } from '../services/webhook.service';

async function runWebhookMetricsTests(): Promise<void> {
  const service = new WebhookService();
  const orgId = 'org-metrics-410b';
  service.clearDeliveryLog(orgId);

  const now = Date.now();
  const DAY = 24 * 3_600_000;

  // Seed deliveries across 24h, 7d, 30d windows + queued items
  const latencies24h = [10, 20, 30, 40, 50, 60, 70, 80, 90, 250];
  for (const ms of latencies24h) {
    service.recordDelivery({
      organizationId: orgId,
      webhookId: 'wh-1',
      status: 'delivered',
      latencyMs: ms,
      timestampMs: now - 1000,
    });
  }
  // 1 failed in 7d window (3 days ago)
  service.recordDelivery({
    organizationId: orgId,
    webhookId: 'wh-1',
    status: 'failed',
    latencyMs: 500,
    timestampMs: now - 3 * DAY,
  });
  // 1 delivered in 30d window (15 days ago)
  service.recordDelivery({
    organizationId: orgId,
    webhookId: 'wh-1',
    status: 'delivered',
    latencyMs: 45,
    timestampMs: now - 15 * DAY,
  });
  // 2 queued deliveries
  service.recordDelivery({
    organizationId: orgId,
    webhookId: 'wh-1',
    status: 'queued',
    latencyMs: 0,
    timestampMs: now,
  });
  service.recordDelivery({
    organizationId: orgId,
    webhookId: 'wh-1',
    status: 'queued',
    latencyMs: 0,
    timestampMs: now,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const q0 = performance.now();
    await service.getOrganizationWebhookMetrics(orgId);
    const elapsedMs = performance.now() - q0;
    const res = await fetch(`http://127.0.0.1:${port}/api/organizations/${orgId}/webhooks/metrics`);

    assert.strictEqual(res.status, 200);
    const body = (await res.json()) as {
      organizationId: string;
      totalDeliveries: number;
      deliveredCount: number;
      failedCount: number;
      successRatePercent: number;
      p95LatencyMs: number;
      queueDepth: number;
      windows: Record<'24h' | '7d' | '30d', { totalDeliveries: number; successRatePercent: number; p95LatencyMs: number }>;
    };

    assert.strictEqual(body.organizationId, orgId);
    assert.strictEqual(body.totalDeliveries, 12);
    assert.strictEqual(body.deliveredCount, 11);
    assert.strictEqual(body.failedCount, 1);
    assert.strictEqual(body.queueDepth, 2);
    assert.strictEqual(body.windows['24h'].totalDeliveries, 10);
    assert.strictEqual(body.windows['24h'].successRatePercent, 100);
    assert.strictEqual(body.windows['24h'].p95LatencyMs, 250);
    assert.strictEqual(body.windows['7d'].totalDeliveries, 11);
    assert.strictEqual(body.windows['30d'].totalDeliveries, 12);
    assert.ok(elapsedMs < 50, `Expected <50ms query time, got ${elapsedMs.toFixed(2)}ms`);

    console.log(`✔ All 5/5 webhook health metrics tests passed (${elapsedMs.toFixed(2)}ms)!`);
  } finally {
    service.clearDeliveryLog(orgId);
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runWebhookMetricsTests().catch((err) => {
  console.error('Webhook metrics tests failed:', err);
  process.exit(1);
});
