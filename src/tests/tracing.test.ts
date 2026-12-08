process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { app } from '../app';
import {
  formatTraceparent,
  initTracing,
  injectTraceHeaders,
  parseTraceparent,
  resolveDefaultSamplingRate,
  tracePrismaQuery,
  type TraceSpan,
} from '../tracing';

async function run() {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  await test('resolveDefaultSamplingRate defaults to 10% in production and 100% in dev', () => {
    delete process.env.OTEL_TRACES_SAMPLER_ARG;
    assert.strictEqual(resolveDefaultSamplingRate('production'), 0.1);
    assert.strictEqual(resolveDefaultSamplingRate('development'), 1.0);
    process.env.OTEL_TRACES_SAMPLER_ARG = '0.25';
    assert.strictEqual(resolveDefaultSamplingRate('production'), 0.25);
    delete process.env.OTEL_TRACES_SAMPLER_ARG;
  });

  await test('parseTraceparent and formatTraceparent round-trip valid W3C headers', () => {
    const raw = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const parsed = parseTraceparent(raw);
    assert.ok(parsed);
    assert.strictEqual(parsed.traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
    assert.strictEqual(parsed.spanId, '00f067aa0ba902b7');
    assert.strictEqual(parsed.sampled, true);
    assert.strictEqual(formatTraceparent(parsed), raw);
    assert.strictEqual(parseTraceparent('invalid-header'), null);
  });

  await test('injectTraceHeaders propagates traceparent to outgoing requests', () => {
    const ctx = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      sampled: true,
    };
    const headers = injectTraceHeaders({ 'Content-Type': 'application/json' }, ctx);
    assert.strictEqual(headers.traceparent, '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01');
  });

  await test('HTTP middleware captures route, status, latency and propagates incoming traceId', async () => {
    const exported: TraceSpan[] = [];
    const tracer = initTracing({
      samplingRate: 1.0,
      onSpanExport: (spans) => {
        exported.push(...spans);
      },
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;
    const incomingTraceId = '11112222333344445555666677778888';

    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { traceparent: `00-${incomingTraceId}-abcdef0123456789-01` },
      });
      assert.strictEqual(res.status, 200);
      const outHeader = res.headers.get('traceparent');
      assert.ok(outHeader && outHeader.includes(incomingTraceId));
      await tracer.flush();

      assert.strictEqual(exported.length, 1);
      assert.strictEqual(exported[0].traceId, incomingTraceId);
      assert.strictEqual(exported[0].attributes['http.route'], '/health');
      assert.strictEqual(exported[0].attributes['http.status_code'], 200);
      assert.strictEqual(exported[0].status.code, 'OK');
      assert.ok(exported[0].durationMs >= 0);

      const otlp = tracer.buildOtlpPayload(exported);
      assert.ok(Array.isArray(otlp.resourceSpans));
    } finally {
      await tracer.shutdown();
      server.close();
    }
  });

  await test('tracePrismaQuery records DB model, operation, and error spans', async () => {
    const exported: TraceSpan[] = [];
    const tracer = initTracing({
      samplingRate: 1.0,
      onSpanExport: (spans) => {
        exported.push(...spans);
      },
    });

    const value = await tracePrismaQuery('Campaign', 'findMany', async () => ['c1']);
    assert.deepStrictEqual(value, ['c1']);

    await assert.rejects(
      () => tracePrismaQuery('Campaign', 'create', async () => { throw new Error('db failure'); }),
      /db failure/
    );

    await tracer.flush();
    assert.strictEqual(exported.length, 2);
    assert.strictEqual(exported[0].name, 'prisma.Campaign.findMany');
    assert.strictEqual(exported[0].status.code, 'OK');
    assert.strictEqual(exported[1].status.code, 'ERROR');
    assert.strictEqual(exported[1].status.message, 'db failure');
  });

  console.log(`\n✅ Tracing tests passed: ${passed}/${passed}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
