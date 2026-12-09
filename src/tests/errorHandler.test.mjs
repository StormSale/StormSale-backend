import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { z } from 'zod';
import { errorHandler } from '../middlewares/errorHandler.middleware.ts';

function buildApp() {
  const app = express();
  app.use(express.json());

  app.get('/db-crash', (_req, _res, next) => {
    const err = new Error('PrismaClientKnownRequestError: SELECT * FROM "users" WHERE secret_hash = $1 failed');
    err.code = 'P2002';
    next(err);
  });

  app.post('/validate', (req, res, next) => {
    try {
      const schema = z.object({ email: z.string().email(), amount: z.number().positive() });
      schema.parse(req.body);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.use(errorHandler);
  return app;
}

test('masks PostgreSQL/Prisma internals on 500 and returns unique requestId', async () => {
  const app = buildApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/db-crash`);
    assert.equal(res.status, 500);
    const json = await res.json();
    assert.equal(json.error, 'Internal Server Error');
    assert.ok(typeof json.requestId === 'string' && json.requestId.length >= 16);
    assert.ok(!JSON.stringify(json).includes('Prisma'));
    assert.ok(!JSON.stringify(json).includes('SELECT'));
  } finally {
    server.close();
  }
});

test('returns 400 with detailed Zod validation issues and requestId', async () => {
  const app = buildApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', amount: -5 }),
    });
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error, 'Validation Error');
    assert.ok(typeof json.requestId === 'string' && json.requestId.length >= 16);
    assert.ok(Array.isArray(json.issues) && json.issues.length >= 2);
  } finally {
    server.close();
  }
});
