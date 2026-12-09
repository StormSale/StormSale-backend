process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { performance } from 'perf_hooks';
import { app } from '../app';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function httpGet(agent: http.Agent, port: number, path: string): Promise<{ status: number; body: string; latencyMs: number }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'GET',
        agent,
        headers: { 'x-forwarded-for': '203.0.113.42' },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            body,
            latencyMs: performance.now() - t0,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function runBenchmarkSuite() {
  const TOTAL_REQUESTS = 500;
  const CONCURRENCY = 25;
  const MAX_P99_MS = 50;
  const MAX_HEAP_GROWTH_MB = 64;

  const handlerLatencies: number[] = [];
  let recording = false;

  const server = http.createServer((req, res) => {
    const start = performance.now();
    const rawUrl = req.url || '';
    res.on('finish', () => {
      if (recording && rawUrl.startsWith('/api/links/bench-redirect-500')) {
        handlerLatencies.push(performance.now() - start);
      }
    });
    app(req, res);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY });

  try {
    const affiliateWallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const slug = 'bench-redirect-500';
    const createRes = await fetch(`${baseUrl}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug,
        targetUrl: 'https://stormsale.io/bench-target',
        campaignId: 'cmp-bench-1',
        affiliateWallet,
      }),
    });
    assert.strictEqual(createRes.status, 201, `Failed to seed benchmark link: HTTP ${createRes.status}`);

    // Warm up JIT and Express route cache
    for (let i = 0; i < 10; i++) {
      const warm = await httpGet(agent, port, `/api/links/${slug}`);
      assert.strictEqual(warm.status, 200);
    }

    const heapBefore = process.memoryUsage().heapUsed;
    let successCount = 0;
    recording = true;

    const suiteStart = performance.now();
    let nextIdx = 0;
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const current = nextIdx++;
        if (current >= TOTAL_REQUESTS) break;
        const res = await httpGet(agent, port, `/api/links/${slug}?subId=bench-${current}`);
        assert.strictEqual(res.status, 200, `Request ${current} returned HTTP ${res.status}`);
        const parsed = JSON.parse(res.body);
        assert.strictEqual(parsed.slug, slug);
        assert.strictEqual(parsed.targetUrl, 'https://stormsale.io/bench-target');
        successCount++;
      }
    });
    await Promise.all(workers);
    recording = false;

    const totalElapsedMs = performance.now() - suiteStart;
    const heapAfter = process.memoryUsage().heapUsed;
    const heapGrowthMb = (heapAfter - heapBefore) / (1024 * 1024);

    handlerLatencies.sort((a, b) => a - b);
    const p50 = percentile(handlerLatencies, 50);
    const p95 = percentile(handlerLatencies, 95);
    const p99 = percentile(handlerLatencies, 99);
    const throughput = (TOTAL_REQUESTS / totalElapsedMs) * 1000;

    // Verify zero dropped clicks (10 warmups + 500 benchmark requests = 510)
    const linksRes = await fetch(`${baseUrl}/api/links/affiliate/${affiliateWallet}`);
    assert.strictEqual(linksRes.status, 200);
    const affiliateLinks = (await linksRes.json()) as Array<{ slug: string; clicksCount: number }>;
    const benchLink = affiliateLinks.find((l) => l.slug === slug);
    assert.ok(benchLink, 'Seeded benchmark link must be present');
    assert.strictEqual(benchLink.clicksCount, 10 + TOTAL_REQUESTS, `Expected ${10 + TOTAL_REQUESTS} clicks, got ${benchLink.clicksCount}`);

    assert.strictEqual(successCount, TOTAL_REQUESTS, '100% success rate required');
    assert.strictEqual(handlerLatencies.length, TOTAL_REQUESTS, 'All requests must be measured');
    assert.ok(p99 < MAX_P99_MS, `Expected p99 handler latency < ${MAX_P99_MS}ms, got ${p99.toFixed(2)}ms`);
    assert.ok(heapGrowthMb < MAX_HEAP_GROWTH_MB, `Heap growth ${heapGrowthMb.toFixed(2)}MB exceeded ${MAX_HEAP_GROWTH_MB}MB`);

    console.log(
      `PASS: shortlink.benchmark.test.ts (requests=${TOTAL_REQUESTS}, success=100%, throughput=${throughput.toFixed(0)} req/s, p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms, p99=${p99.toFixed(2)}ms, heapDelta=${heapGrowthMb.toFixed(2)}MB, clicks=${benchLink.clicksCount})`
    );
  } finally {
    agent.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runBenchmarkSuite().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
