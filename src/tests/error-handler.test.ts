import assert from 'assert';
import express from 'express';
import http from 'http';
import { z } from 'zod';
import { errorHandler } from '../middlewares/errorHandler.middleware';

function request(port: number, path: string): Promise<{ status: number; body: Record<string, unknown>; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          body: JSON.parse(raw || '{}'),
          headers: res.headers,
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  const testApp = express();

  testApp.get('/db-error', (_req, _res, next) => {
    const err = new Error('PrismaClientKnownRequestError: Invalid `prisma.user.findUnique()` SELECT * FROM users WHERE password_hash = ...');
    next(err);
  });

  testApp.get('/zod-error', (_req, _res, next) => {
    const schema = z.object({ wallet: z.string().regex(/^G[A-Z2-7]{55}$/) });
    const parsed = schema.safeParse({ wallet: 'invalid' });
    if (!parsed.success) {
      next(parsed.error);
    }
  });

  testApp.get('/client-error', (_req, _res, next) => {
    const err = Object.assign(new Error('Invalid campaign id'), { status: 404, expose: true });
    next(err);
  });

  testApp.use(errorHandler);

  const server = await new Promise<http.Server>((resolve) => {
    const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address();
    assert(addr && typeof addr === 'object', 'Server address expected');
    const port = addr.port;

    // 1. Database / Prisma errors masked with sanitized 500 + requestId
    const dbRes = await request(port, '/db-error');
    assert.strictEqual(dbRes.status, 500, 'DB error must return HTTP 500');
    assert.strictEqual(dbRes.body.error, 'Internal Server Error');
    assert.strictEqual(typeof dbRes.body.requestId, 'string');
    assert((dbRes.body.requestId as string).length >= 16, 'requestId must be non-empty');
    assert(!JSON.stringify(dbRes.body).includes('Prisma'), 'Must not leak Prisma internals');
    assert(!JSON.stringify(dbRes.body).includes('SELECT'), 'Must not leak SQL internals');

    // 2. Unique requestId across distinct errors
    const dbRes2 = await request(port, '/db-error');
    assert.notStrictEqual(dbRes.body.requestId, dbRes2.body.requestId, 'Each error must have unique requestId');

    // 3. Zod validation errors return 400 with detailed issues
    const zodRes = await request(port, '/zod-error');
    assert.strictEqual(zodRes.status, 400, 'ZodError must return HTTP 400');
    assert.strictEqual(zodRes.body.error, 'Validation Error');
    assert(Array.isArray(zodRes.body.issues) && zodRes.body.issues.length > 0, 'Zod issues must be preserved');
    assert.strictEqual(typeof zodRes.body.requestId, 'string');

    // 4. Exposed 4xx client errors preserve status
    const clientRes = await request(port, '/client-error');
    assert.strictEqual(clientRes.status, 404);
    assert.strictEqual(clientRes.body.error, 'Invalid campaign id');

    console.log('✔ All 4 centralized error handler tests passed!');
  } finally {
    server.close();
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
