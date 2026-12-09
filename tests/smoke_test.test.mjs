import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';

function runSmoke(env) {
  return new Promise((resolve) => {
    execFile('bash', ['scripts/smoke_test.sh'], { env: { ...process.env, ...env }, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ status: err ? (err.code ?? 1) : 0, stdout, stderr });
    });
  });
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

test('smoke_test.sh exits 0 when all 3 endpoints succeed', async () => {
  const { server, url } = await startMockServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'OK' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/users') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'u1', walletAddress: 'GSMOKE' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/campaigns') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 'c1', title: 'Launch' }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const res = await runSmoke({ BASE_URL: url, TIMEOUT_SEC: '3' });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /\[SMOKE OK\]/);
  } finally {
    server.close();
  }
});

test('smoke_test.sh exits 1 with diagnostics if /health returns 503', async () => {
  const { server, url } = await startMockServer((req, res) => {
    res.writeHead(503);
    res.end('down');
  });
  try {
    const res = await runSmoke({ BASE_URL: url, TIMEOUT_SEC: '3' });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /GET \/health expected 200, got 503/);
  } finally {
    server.close();
  }
});

test('smoke_test.sh exits 1 if /api/campaigns returns non-array JSON', async () => {
  const { server, url } = await startMockServer((req, res) => {
    if (req.url === '/health' || req.url === '/api/users') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unexpected object' }));
  });
  try {
    const res = await runSmoke({ BASE_URL: url, TIMEOUT_SEC: '3' });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /expected JSON array/);
  } finally {
    server.close();
  }
});

test('smoke_test.sh exits 1 on unreachable target', async () => {
  const res = await runSmoke({ BASE_URL: 'http://127.0.0.1:1', TIMEOUT_SEC: '1' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /\[SMOKE FAIL\]/);
});
