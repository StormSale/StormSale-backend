process.env.NODE_ENV = 'test';

import assert from 'assert';
import http from 'http';
import { app } from '../app';

async function runEditHistoryTests() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  try {
    const ownerWallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const otherWallet = 'GDZ3A7OQG6FHKH6R3O2XZS5G442XMQ34F35Z4U5Q73A4H6Z3J2B5TEST';
    const slug = 'editable-deal-69';

    // Create initial short link
    const createRes = await fetch(`${baseUrl}/api/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug,
        targetUrl: 'https://stormsale.io/landing-v1',
        campaignId: 'cmp-edit-69',
        affiliateWallet: ownerWallet,
      }),
    });
    assert.strictEqual(createRes.status, 201);
    passed++;

    // 1. Reject unauthenticated edit
    const unauthRes = await fetch(`${baseUrl}/api/links/${slug}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUrl: 'https://stormsale.io/hacked' }),
    });
    assert.strictEqual(unauthRes.status, 401);
    passed++;

    // 2. Reject non-owner edit with 403
    const forbiddenRes = await fetch(`${baseUrl}/api/links/${slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-affiliate-wallet': otherWallet,
      },
      body: JSON.stringify({ targetUrl: 'https://stormsale.io/hijack' }),
    });
    assert.strictEqual(forbiddenRes.status, 403);
    passed++;

    // 3. Owner edits targetUrl via PATCH /api/links/:slug
    const editRes = await fetch(`${baseUrl}/api/links/${slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerWallet}`,
      },
      body: JSON.stringify({ targetUrl: 'https://stormsale.io/landing-v2' }),
    });
    assert.strictEqual(editRes.status, 200);
    const editPayload = (await editRes.json()) as any;
    assert.strictEqual(editPayload.link.targetUrl, 'https://stormsale.io/landing-v2');
    assert.strictEqual(editPayload.historyEntry.previousUrl, 'https://stormsale.io/landing-v1');
    assert.strictEqual(editPayload.historyEntry.newUrl, 'https://stormsale.io/landing-v2');
    assert.ok(editPayload.historyEntry.editedAt);
    passed++;

    // 4. Redirect immediately resolves to updated URL
    const resolveRes = await fetch(`${baseUrl}/api/links/${slug}`);
    assert.strictEqual(resolveRes.status, 200);
    const resolved = (await resolveRes.json()) as any;
    assert.strictEqual(resolved.targetUrl, 'https://stormsale.io/landing-v2');
    passed++;

    // 5. Audit history endpoint returns full record
    const histRes = await fetch(`${baseUrl}/api/links/${slug}/history`);
    assert.strictEqual(histRes.status, 200);
    const history = (await histRes.json()) as any[];
    assert.strictEqual(history.length, 1);
    assert.strictEqual(history[0].previousUrl, 'https://stormsale.io/landing-v1');
    assert.strictEqual(history[0].newUrl, 'https://stormsale.io/landing-v2');
    assert.strictEqual(history[0].editedBy, ownerWallet.toLowerCase());
    passed++;

    console.log(`PASS: shortlink.edit.test.ts (${passed} test groups passed, 0 failed)`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runEditHistoryTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
