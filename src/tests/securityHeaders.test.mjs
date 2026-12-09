import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cors from 'cors';
import { isAllowedOrigin, securityHeaders, strictCorsOptions } from '../middlewares/security.middleware.ts';

function buildSecureApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(cors(strictCorsOptions));
  app.get('/health', (_req, res) => res.status(200).json({ status: 'OK' }));
  app.use((err, _req, res, _next) => {
    if (err && String(err.message).includes('CORS')) {
      res.status(403).json({ error: 'CORS origin rejected' });
      return;
    }
    res.status(500).json({ error: 'Internal Server Error' });
  });
  return app;
}

test('isAllowedOrigin accepts stormsale.io, *.stormsale.io, localhost:3000 and rejects untrusted domains', () => {
  assert.equal(isAllowedOrigin('https://stormsale.io'), true);
  assert.equal(isAllowedOrigin('https://app.stormsale.io'), true);
  assert.equal(isAllowedOrigin('http://localhost:3000'), true);
  assert.equal(isAllowedOrigin('https://evil.example'), false);
  assert.equal(isAllowedOrigin('https://stormsale.io.evil.com'), false);
  assert.equal(isAllowedOrigin('http://app.stormsale.io'), false);
});

test('sets CSP, X-Frame-Options, HSTS, X-Content-Type-Options and removes X-Powered-By', async () => {
  const app = buildSecureApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://app.stormsale.io' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy')?.includes("default-src 'self'"));
    assert.ok(res.headers.get('strict-transport-security')?.includes('max-age=31536000'));
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://app.stormsale.io');
  } finally {
    server.close();
  }
});

test('rejects unapproved cross-origin requests', async () => {
  const app = buildSecureApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  } finally {
    server.close();
  }
});
