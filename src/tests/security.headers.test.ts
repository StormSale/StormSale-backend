process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { app, isAllowedOrigin } from '../app';

async function runSecurityHeaderTests() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Helmet headers present & X-Powered-By disabled
    const res = await fetch(`${baseUrl}/health`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('x-powered-by'), null, 'X-Powered-By must be disabled');
    assert.ok(res.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options nosniff required');
    assert.ok(res.headers.get('x-frame-options'), 'X-Frame-Options required');
    assert.ok(res.headers.get('content-security-policy'), 'Content-Security-Policy required');

    // 2. Approved origins allowed
    for (const origin of ['https://stormsale.io', 'https://app.stormsale.io', 'http://localhost:3000']) {
      assert.strictEqual(isAllowedOrigin(origin), true, `Expected ${origin} to be allowed`);
      const corsRes = await fetch(`${baseUrl}/health`, { headers: { Origin: origin } });
      assert.strictEqual(corsRes.status, 200);
      assert.strictEqual(corsRes.headers.get('access-control-allow-origin'), origin);
    }

    // 3. Unapproved origins rejected
    for (const badOrigin of ['https://evil.example.com', 'https://stormsale.io.attacker.com', 'http://localhost:4000']) {
      assert.strictEqual(isAllowedOrigin(badOrigin), false, `Expected ${badOrigin} to be rejected`);
      const badRes = await fetch(`${baseUrl}/health`, { headers: { Origin: badOrigin } });
      assert.strictEqual(badRes.headers.get('access-control-allow-origin'), null);
      assert.ok(badRes.status >= 400, `Expected error status for ${badOrigin}, got ${badRes.status}`);
    }

    console.log('✓ All 3 security header & strict CORS tests passed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runSecurityHeaderTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
