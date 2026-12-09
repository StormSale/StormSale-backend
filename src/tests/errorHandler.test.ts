process.env.NODE_ENV = 'test';

import assert from 'assert';
import express from 'express';
import http from 'http';
import { z } from 'zod';
import { errorHandler } from '../middlewares/errorHandler.middleware';

async function runErrorHandlerTests() {
  const testApp = express();
  testApp.use(express.json());

  testApp.get('/db-error', (_req, _res, next) => {
    next(new Error('Invalid `prisma.user.findUnique()` invocation: relation "User" does not exist at PostgreSQL 5432'));
  });

  testApp.post('/zod-error', (req, res, next) => {
    try {
      z.object({ walletAddress: z.string().min(10) }).parse(req.body);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  testApp.use(errorHandler);

  const server = http.createServer(testApp);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Masks database / Prisma internal errors with 500 and unique requestId
    const res1 = await fetch(`${baseUrl}/db-error`);
    assert.strictEqual(res1.status, 500);
    const body1 = await res1.json();
    assert.strictEqual(body1.error, 'Internal Server Error');
    assert.ok(typeof body1.requestId === 'string' && body1.requestId.length > 10);
    assert.strictEqual(JSON.stringify(body1).includes('prisma'), false);
    assert.strictEqual(JSON.stringify(body1).includes('PostgreSQL'), false);

    // 2. Returns a unique requestId per error
    const res2 = await fetch(`${baseUrl}/db-error`);
    const body2 = await res2.json();
    assert.notStrictEqual(body1.requestId, body2.requestId);

    // 3. Preserves Zod validation errors as 400 with detailed issues
    const res3 = await fetch(`${baseUrl}/zod-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress: 'short' }),
    });
    assert.strictEqual(res3.status, 400);
    const body3 = await res3.json();
    assert.ok(Array.isArray(body3.error) && body3.error.length > 0);

    console.log('✓ All 3 centralized errorHandler tests passed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runErrorHandlerTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
