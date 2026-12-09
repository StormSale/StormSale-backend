import assert from 'assert';
import http from 'http';
import { AddressInfo } from 'net';
import { app } from '../app';

async function runPayloadLimitTests(): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Small payload (<= 100KB) is parsed normally (not rejected with 413)
    const smallPayload = JSON.stringify({ data: 'a'.repeat(1024) });
    const smallRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: smallPayload,
    });
    assert.notStrictEqual(
      smallRes.status,
      413,
      `Expected small payload (<= 100KB) not to return 413, got ${smallRes.status}`
    );

    // 2. Oversized payload (> 100KB) is immediately rejected with 413 Payload Too Large
    const oversizedPayload = JSON.stringify({ data: 'x'.repeat(150 * 1024) });
    const largeRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    assert.strictEqual(
      largeRes.status,
      413,
      `Expected oversized payload (> 100KB) to return 413, got ${largeRes.status}`
    );
    const body = (await largeRes.json()) as { error?: string };
    assert.strictEqual(body.error, 'Payload Too Large');

    console.log('✔ Payload size limit tests passed (2/2)!');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runPayloadLimitTests().catch((err) => {
  console.error('Payload size limit test failed:', err);
  process.exit(1);
});
