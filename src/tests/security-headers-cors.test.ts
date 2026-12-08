import assert from 'assert';
import http from 'http';
import { app, isAllowedOrigin } from '../app';

function getWithOrigin(port: number, origin?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (origin) headers.Origin = origin;
    const req = http.request({ hostname: '127.0.0.1', port, path: '/health', method: 'GET', headers }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  // Unit assertions for origin matcher
  assert.strictEqual(isAllowedOrigin('https://stormsale.io'), true);
  assert.strictEqual(isAllowedOrigin('https://app.stormsale.io'), true);
  assert.strictEqual(isAllowedOrigin('http://localhost:3000'), true);
  assert.strictEqual(isAllowedOrigin('https://evil-stormsale.io'), false);
  assert.strictEqual(isAllowedOrigin('https://attacker.example.com'), false);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address();
    assert(addr && typeof addr === 'object', 'Server address expected');
    const port = addr.port;

    // 1. Helmet headers present and X-Powered-By removed
    const base = await getWithOrigin(port);
    assert.strictEqual(base.status, 200);
    assert.strictEqual(base.headers['x-powered-by'], undefined, 'X-Powered-By must be disabled');
    assert.strictEqual(base.headers['x-content-type-options'], 'nosniff', 'Helmet X-Content-Type-Options expected');
    assert(Boolean(base.headers['content-security-policy']), 'Helmet CSP header expected');
    assert(Boolean(base.headers['x-frame-options']), 'Helmet X-Frame-Options expected');
    assert(Boolean(base.headers['strict-transport-security']), 'Helmet HSTS header expected');

    // 2. Approved origins receive Access-Control-Allow-Origin
    for (const okOrigin of ['https://stormsale.io', 'https://app.stormsale.io', 'http://localhost:3000']) {
      const res = await getWithOrigin(port, okOrigin);
      assert.strictEqual(res.status, 200, `${okOrigin} should succeed`);
      assert.strictEqual(res.headers['access-control-allow-origin'], okOrigin, `${okOrigin} must be reflected in ACAO`);
    }

    // 3. Unapproved origin is rejected with 403 and no ACAO header
    const bad = await getWithOrigin(port, 'https://evil.example.com');
    assert.strictEqual(bad.status, 403, `Unapproved origin must be rejected with 403, got ${bad.status}`);
    assert.strictEqual(bad.headers['access-control-allow-origin'], undefined, 'Unapproved origin must not receive ACAO');

    console.log('✔ All 5 Helmet & strict CORS security tests passed!');
  } finally {
    server.close();
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
