import assert from 'assert';
import http from 'http';
import { AddressInfo } from 'net';
import { app } from '../app';

const ADDR_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ADDR_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const ADDR_C = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const ADDR_D = 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
const ADDR_E = 'GEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';
const ADDR_F = 'GFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';

async function postReferral(baseUrl: string, recruiterAddress: string, childAddress: string) {
  const res = await fetch(`${baseUrl}/api/referrals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recruiterAddress, childAddress }),
  });
  const body = (await res.json()) as { error?: string; id?: string };
  return { status: res.status, body };
}

async function runCycleDetectionTests(): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Direct cycle: E recruits F, then F tries to recruit E -> 400 Circular referral loop detected
    const ef = await postReferral(baseUrl, ADDR_E, ADDR_F);
    assert.strictEqual(ef.status, 201);

    const fe = await postReferral(baseUrl, ADDR_F, ADDR_E);
    assert.strictEqual(fe.status, 400);
    assert.strictEqual(fe.body.error, 'Circular referral loop detected');

    // 2. Indirect 3-node cycle: A -> B -> C, then C tries to recruit A -> 400
    const ab = await postReferral(baseUrl, ADDR_A, ADDR_B);
    assert.strictEqual(ab.status, 201);

    const bc = await postReferral(baseUrl, ADDR_B, ADDR_C);
    assert.strictEqual(bc.status, 201);

    const ca = await postReferral(baseUrl, ADDR_C, ADDR_A);
    assert.strictEqual(ca.status, 400);
    assert.strictEqual(ca.body.error, 'Circular referral loop detected');

    // 3. Deeper 4-node cycle: C -> D succeeds, then D -> A fails with 400
    const cd = await postReferral(baseUrl, ADDR_C, ADDR_D);
    assert.strictEqual(cd.status, 201);

    const da = await postReferral(baseUrl, ADDR_D, ADDR_A);
    assert.strictEqual(da.status, 400);
    assert.strictEqual(da.body.error, 'Circular referral loop detected');

    console.log('✔ All 4/4 referral tree cycle detection tests passed!');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

runCycleDetectionTests().catch((err) => {
  console.error('Referral cycle detection test failed:', err);
  process.exit(1);
});
