process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { app } from '../app';

async function runQrTests() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  try {
    const wallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const slug = 'qr-promo-60';

    const createRes = await fetch(`${baseUrl}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug,
        targetUrl: 'https://stormsale.io/live-event',
        campaignId: 'cmp-qr-60',
        affiliateWallet: wallet,
      }),
    });
    assert.strictEqual(createRes.status, 201);
    passed++;

    // 1. Generate PNG QR code with custom size and verify PNG magic bytes + Cache-Control 24h
    const pngRes = await fetch(`${baseUrl}/api/links/${slug}/qr?format=png&size=300`);
    assert.strictEqual(pngRes.status, 200);
    assert.ok(pngRes.headers.get('content-type')?.includes('image/png'));
    assert.strictEqual(pngRes.headers.get('cache-control'), 'public, max-age=86400');
    const pngBuf = Buffer.from(await pngRes.arrayBuffer());
    assert.ok(pngBuf.length > 100, 'PNG buffer should be non-empty');
    // Verify PNG signature 89 50 4E 47 0D 0A 1A 0A
    assert.deepStrictEqual(
      Array.from(pngBuf.subarray(0, 8)),
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      'Response must be a valid PNG image'
    );
    passed++;

    // 2. Generate SVG QR code with custom brand colors
    const svgRes = await fetch(
      `${baseUrl}/api/links/${slug}/qr?format=svg&size=320&darkColor=%231a2b3c&lightColor=%23f5f7fa`
    );
    assert.strictEqual(svgRes.status, 200);
    assert.ok(svgRes.headers.get('content-type')?.includes('image/svg+xml'));
    assert.strictEqual(svgRes.headers.get('cache-control'), 'public, max-age=86400');
    const svgText = await svgRes.text();
    assert.ok(svgText.includes('<svg') && svgText.includes('</svg>'), 'Response must be valid SVG');
    assert.ok(svgText.toLowerCase().includes('#1a2b3c'), 'SVG should reflect custom darkColor');
    passed++;

    // 3. Reject invalid format / size with 400
    const badRes = await fetch(`${baseUrl}/api/links/${slug}/qr?format=gif&size=10`);
    assert.strictEqual(badRes.status, 400);
    passed++;

    // 4. Return 404 for unknown slug
    const notFoundRes = await fetch(`${baseUrl}/api/links/nonexistent-slug/qr?format=png`);
    assert.strictEqual(notFoundRes.status, 404);
    passed++;

    console.log(`PASS: shortlink.qr.test.ts (${passed} test groups passed, 0 failed)`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runQrTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
