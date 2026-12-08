process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { app } from '../app';

const execFileAsync = promisify(execFile);

async function runSmokeScriptTests() {
  const scriptPath = path.resolve(__dirname, '../../scripts/smoke_test.sh');
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Live in-process server passes all 3 smoke checks with exit code 0
    const { stdout } = await execFileAsync('bash', [scriptPath], {
      env: { ...process.env, BASE_URL: baseUrl, SMOKE_TIMEOUT: '5' },
      encoding: 'utf-8',
    });
    assert(stdout.includes('PASS GET /health'), 'Expected GET /health PASS');
    assert(stdout.includes('PASS POST /api/users'), 'Expected POST /api/users PASS');
    assert(stdout.includes('PASS GET /api/campaigns'), 'Expected GET /api/campaigns PASS');
    assert(stdout.includes('ALL 3 END-TO-END SMOKE CHECKS PASSED'), 'Expected summary PASS');
    console.log('  ✓ smoke_test.sh passes all 3 live endpoint checks (exit 0)');

    // 2. Unreachable target fails cleanly with non-zero exit code
    let failedAsExpected = false;
    try {
      await execFileAsync('bash', [scriptPath], {
        env: { ...process.env, BASE_URL: 'http://127.0.0.1:1', SMOKE_TIMEOUT: '2' },
      });
    } catch {
      failedAsExpected = true;
    }
    assert.strictEqual(failedAsExpected, true, 'Expected non-zero exit on unreachable server');
    console.log('  ✓ smoke_test.sh exits non-zero when target is unreachable');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runSmokeScriptTests()
  .then(() => {
    console.log('✔ Smoke test suite PASSED (2/2)');
    process.exit(0);
  })
  .catch((err) => {
    console.error('✗ Smoke test suite FAILED:', err);
    process.exit(1);
  });
