import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const PAYLOAD_BYTE_LIMIT = '100kb';

function buildLimitedApp() {
  const app = express();
  app.use(express.json({ limit: PAYLOAD_BYTE_LIMIT }));
  app.post('/echo', (req, res) => {
    res.status(200).json({ ok: true, size: JSON.stringify(req.body).length });
  });
  app.use((err, _req, res, next) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)) {
      res.status(413).json({ error: 'Payload Too Large', limit: PAYLOAD_BYTE_LIMIT });
      return;
    }
    next(err);
  });
  return app;
}

test('allows JSON payloads <= 100KB with HTTP 200', async () => {
  const app = buildLimitedApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const body = JSON.stringify({ data: 'a'.repeat(50 * 1024) });
    const res = await fetch(`http://127.0.0.1:${port}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
  } finally {
    server.close();
  }
});

test('rejects JSON payloads > 100KB with HTTP 413 Payload Too Large', async () => {
  const app = buildLimitedApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const body = JSON.stringify({ data: 'x'.repeat(120 * 1024) });
    const res = await fetch(`http://127.0.0.1:${port}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(res.status, 413);
    const json = await res.json();
    assert.equal(json.error, 'Payload Too Large');
    assert.equal(json.limit, '100kb');
  } finally {
    server.close();
  }
});
