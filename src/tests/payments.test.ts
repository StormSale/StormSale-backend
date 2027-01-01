import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { computeDelivery, PaymentsService } from '../modules/payments/payments.service';
import { startTestDatabase } from './helpers/database';
import { POLAR_TEST_SECRET, signPolarWebhook, startHarness, type Harness } from './helpers/harness';

let database: Awaited<ReturnType<typeof startTestDatabase>>;
let h: Harness;

before(async () => {
  database = await startTestDatabase();
  h = await startHarness(database.url);
});

after(async () => {
  await h?.close();
  await database?.stop();
});

beforeEach(() => {
  h.treasury.deliveries.length = 0;
  h.treasury.receive.clear();
  h.treasury.available = true;
});

const newWallet = async () => {
  const keypair = Keypair.random();
  return { address: keypair.publicKey(), token: await h.login(keypair) };
};

/** Posts a correctly signed Polar webhook. */
const sendWebhook = async (payload: unknown, headers?: Record<string, string>) => {
  const raw = JSON.stringify(payload);
  return h.request('POST', '/api/payments/webhooks/polar', { raw, headers: headers ?? signPolarWebhook(raw) });
};

const orderPaid = (checkoutId: string, overrides: Record<string, unknown> = {}) => ({
  type: 'order.paid',
  timestamp: new Date().toISOString(),
  data: {
    id: `ord_${checkoutId}`,
    paid: true,
    currency: 'usd',
    net_amount: 2500,
    checkout_id: checkoutId,
    metadata: {},
    ...overrides,
  },
});

const createTopUp = async (token: string, body: Record<string, unknown> = { usd: 25, asset: 'USDC' }) => {
  const res = await h.request('POST', '/api/payments/topups', { token, body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const checkout = h.checkouts.at(-1)!;
  return { order: res.body.order, checkout };
};

describe('payments: pricing', () => {
  it('computes delivery with integer stroop maths, fee taken, rounded down', () => {
    assert.equal(computeDelivery(2500, 1, 150).assetAmount, '24.6250000');
    assert.equal(computeDelivery(1000, 8.1234567, 0).assetAmount, '81.2345670');
    assert.equal(computeDelivery(1, 1, 150).assetAmount, '0.0098500');
  });

  it('publishes config and quotes without an account', async () => {
    const config = await h.request('GET', '/api/payments/config');
    assert.equal(config.status, 200);
    assert.equal(config.body.card.enabled, true);
    assert.equal(config.body.card.sandbox, true);
    assert.deepEqual(config.body.card.assets, ['USDC', 'XLM']);

    const quote = await h.request('POST', '/api/payments/quote', { body: { usd: 10, asset: 'XLM' } });
    assert.equal(quote.status, 200);
    assert.equal(quote.body.assetAmount, '78.8000000'); // 10 × 8 XLM, minus 1.5%
  });

  it('enforces the configured amount range', async () => {
    assert.equal((await h.request('POST', '/api/payments/quote', { body: { usd: 1, asset: 'USDC' } })).status, 400);
    assert.equal((await h.request('POST', '/api/payments/quote', { body: { usd: 5000, asset: 'USDC' } })).status, 400);
  });

  it('reports 503 when prices are unavailable', async () => {
    h.treasury.available = false;
    const res = await h.request('POST', '/api/payments/quote', { body: { usd: 10, asset: 'XLM' } });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'PAYMENTS_UNAVAILABLE');
  });
});

describe('payments: card top-up lifecycle', () => {
  it('requires a session to start a top-up', async () => {
    assert.equal((await h.request('POST', '/api/payments/topups', { body: { usd: 25, asset: 'USDC' } })).status, 401);
  });

  it('creates a Polar checkout bound to the account, then delivers once on order.paid', async () => {
    const user = await newWallet();
    const { order, checkout } = await createTopUp(user.token);
    assert.equal(order.status, 'PENDING');
    assert.equal(order.assetAmount, '24.6250000');
    assert.equal(checkout.amountCents, 2500);
    assert.equal(checkout.address, user.address);
    assert.equal(checkout.orderId, order.id);

    const first = await sendWebhook(orderPaid(checkout.id));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.orderId, order.id);

    const after = await h.request('GET', `/api/payments/topups/${order.id}`, { token: user.token });
    assert.equal(after.body.status, 'FULFILLED');
    assert.equal(after.body.checkoutUrl, null);
    assert.equal(h.treasury.deliveries.length, 1);
    assert.deepEqual(
      { ...h.treasury.deliveries[0], hash: undefined },
      { address: user.address, asset: 'USDC', amount: '24.6250000', memo: order.id, createAccount: false, hash: undefined },
    );
    assert.equal(after.body.txHash, h.treasury.deliveries[0].hash);

    // Polar retries and duplicate deliveries of the same event are harmless.
    await sendWebhook(orderPaid(checkout.id));
    await sendWebhook(orderPaid(checkout.id));
    assert.equal(h.treasury.deliveries.length, 1);
  });

  it('rejects unsigned, mis-signed and stale webhooks', async () => {
    const user = await newWallet();
    const { checkout } = await createTopUp(user.token);
    const raw = JSON.stringify(orderPaid(checkout.id));

    assert.equal((await h.request('POST', '/api/payments/webhooks/polar', { raw })).status, 403);
    const wrongKey = signPolarWebhook(raw, `whsec_${Buffer.from('not-the-right-secret-at-all-000000').toString('base64')}`);
    assert.equal((await h.request('POST', '/api/payments/webhooks/polar', { raw, headers: wrongKey })).status, 403);
    // A valid signature over different bytes (tampered amount) fails too.
    const tampered = JSON.stringify(orderPaid(checkout.id, { net_amount: 999999 }));
    assert.equal(
      (await h.request('POST', '/api/payments/webhooks/polar', { raw: tampered, headers: signPolarWebhook(raw) })).status,
      403,
    );
    const stale = { ...signPolarWebhook(raw), 'webhook-timestamp': String(Math.floor(Date.now() / 1000) - 3600) };
    assert.equal((await h.request('POST', '/api/payments/webhooks/polar', { raw, headers: stale })).status, 403);
    assert.equal(h.treasury.deliveries.length, 0);
    assert.ok(POLAR_TEST_SECRET.startsWith('whsec_'));
  });

  it('rejects malformed payloads and acknowledges unknown event types', async () => {
    const malformed = await sendWebhook({ type: 'order.paid', data: { id: 'x' } });
    assert.equal(malformed.status, 400);
    const unknown = await sendWebhook({ type: 'future.event', data: {} });
    assert.equal(unknown.status, 202);
  });

  it('fails an order whose paid amount does not cover the quote', async () => {
    const user = await newWallet();
    const { order, checkout } = await createTopUp(user.token);
    await sendWebhook(orderPaid(checkout.id, { net_amount: 100 }));
    const res = await h.request('GET', `/api/payments/topups/${order.id}`, { token: user.token });
    assert.equal(res.body.status, 'FAILED');
    assert.match(res.body.failureReason, /does not cover/);
    assert.equal(h.treasury.deliveries.length, 0);
  });

  it('waits for a USDC trustline, then delivers on retry', async () => {
    const user = await newWallet();
    h.treasury.receive.set(user.address, 'needs_trustline');
    const { order, checkout } = await createTopUp(user.token);
    await sendWebhook(orderPaid(checkout.id));
    let res = await h.request('GET', `/api/payments/topups/${order.id}`, { token: user.token });
    assert.equal(res.body.status, 'AWAITING_TRUSTLINE');
    assert.equal(h.treasury.deliveries.length, 0);

    h.treasury.receive.set(user.address, 'ok');
    res = await h.request('POST', `/api/payments/topups/${order.id}/retry`, { token: user.token });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'FULFILLED');
    assert.equal(h.treasury.deliveries.length, 1);

    // Nothing left to retry.
    assert.equal((await h.request('POST', `/api/payments/topups/${order.id}/retry`, { token: user.token })).status, 409);
  });

  it('activates a brand-new account with XLM via createAccount', async () => {
    const user = await newWallet();
    h.treasury.receive.set(user.address, 'no_account');
    const { checkout } = await createTopUp(user.token, { usd: 10, asset: 'XLM' });
    await sendWebhook(orderPaid(checkout.id, { net_amount: 1000 }));
    assert.equal(h.treasury.deliveries.length, 1);
    assert.equal(h.treasury.deliveries[0].createAccount, true);
    assert.equal(h.treasury.deliveries[0].asset, 'XLM');
  });

  it('never pays twice when a submission times out after landing', async () => {
    const user = await newWallet();
    const { order, checkout } = await createTopUp(user.token);
    h.treasury.failAfterSubmitOnce = true;
    await sendWebhook(orderPaid(checkout.id));
    let res = await h.request('GET', `/api/payments/topups/${order.id}`, { token: user.token });
    assert.equal(res.body.status, 'FAILED');
    assert.equal(h.treasury.deliveries.length, 1); // it did land on-chain

    // Admin retry finds the earlier delivery by memo instead of sending again.
    res = await h.request('POST', `/api/admin/payments/${order.id}/retry`, {
      token: await h.login(h.admin),
      body: { reason: 'Horizon timeout during delivery' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'FULFILLED');
    assert.equal(res.body.txHash, h.treasury.deliveries[0].hash);
    assert.equal(h.treasury.deliveries.length, 1);
  });

  it('the sweeper reclaims abandoned claims and delivers paid orders', async () => {
    const user = await newWallet();
    const { order, checkout } = await createTopUp(user.token);
    // Simulate a crash: paid, claimed, never finished.
    await h.ctx.db.paymentOrder.update({
      where: { id: order.id },
      data: { status: 'FULFILLING', paidAt: new Date(), updatedAt: new Date(Date.now() - 10 * 60 * 1000) },
    });
    assert.ok(checkout.id);
    await new PaymentsService(h.ctx).sweep();
    const res = await h.request('GET', `/api/payments/topups/${order.id}`, { token: user.token });
    assert.equal(res.body.status, 'FULFILLED');
    assert.equal(h.treasury.deliveries.length, 1);
  });

  it('expires unpaid checkouts and refunds undelivered orders', async () => {
    const user = await newWallet();
    const a = await createTopUp(user.token);
    await sendWebhook({ type: 'checkout.expired', timestamp: new Date().toISOString(), data: { id: a.checkout.id, status: 'expired' } });
    assert.equal((await h.request('GET', `/api/payments/topups/${a.order.id}`, { token: user.token })).body.status, 'EXPIRED');

    h.treasury.receive.set(user.address, 'needs_trustline');
    const b = await createTopUp(user.token);
    await sendWebhook(orderPaid(b.checkout.id));
    await sendWebhook({ ...orderPaid(b.checkout.id), type: 'order.refunded' });
    assert.equal((await h.request('GET', `/api/payments/topups/${b.order.id}`, { token: user.token })).body.status, 'REFUNDED');
  });

  it('flags a refund that arrives after delivery for admin review', async () => {
    const user = await newWallet();
    const { order, checkout } = await createTopUp(user.token);
    await sendWebhook(orderPaid(checkout.id));
    await sendWebhook({ ...orderPaid(checkout.id), type: 'order.refunded' });
    const res = await h.request('GET', `/api/payments/topups/${order.id}`, { token: user.token });
    assert.equal(res.body.status, 'FULFILLED');
    const log = await h.request('GET', '/api/admin/audit-log?action=PAYMENT_REFUNDED_AFTER_DELIVERY', {
      token: await h.login(h.admin),
    });
    assert.ok(log.body.items.some((e: { target: string }) => e.target === order.id));
  });

  it('keeps top-ups private to their owner', async () => {
    const owner = await newWallet();
    const stranger = await newWallet();
    const { order } = await createTopUp(owner.token);
    assert.equal((await h.request('GET', `/api/payments/topups/${order.id}`, { token: stranger.token })).status, 403);
    const list = await h.request('GET', '/api/payments/topups', { token: stranger.token });
    assert.ok(!list.body.items.some((o: { id: string }) => o.id === order.id));
  });
});

describe('ramps (SEP-24 history and anchor callbacks)', () => {
  it('records a ramp, links the anchor transaction and accepts the anchor callback', async () => {
    const user = await newWallet();
    const created = await h.request('POST', '/api/ramps', {
      token: user.token,
      body: { anchorDomain: 'TestAnchor.Stellar.org', kind: 'WITHDRAWAL', assetCode: 'usdc', amount: '50' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.ramp.anchorDomain, 'testanchor.stellar.org');
    assert.equal(created.body.ramp.assetCode, 'USDC');
    assert.equal(created.body.ramp.callbackToken, undefined);
    const callbackUrl: string = created.body.callbackUrl;
    assert.match(callbackUrl, /^https:\/\/api\.stormsale\.test\/api\/ramps\/callback\/[A-Za-z0-9_-]{43}$/);
    const id = created.body.ramp.id;

    const patched = await h.request('PATCH', `/api/ramps/${id}`, {
      token: user.token,
      body: { transaction: { id: 'anchor-tx-1', status: 'pending_user_transfer_start', amount_in: '50' } },
    });
    assert.equal(patched.body.anchorTxId, 'anchor-tx-1');
    assert.equal(patched.body.status, 'pending_user_transfer_start');
    assert.equal(patched.body.anchorConfirmed, false);

    const callbackPath = new URL(callbackUrl).pathname;
    const callback = await h.request('POST', callbackPath, {
      body: { transaction: { id: 'anchor-tx-1', kind: 'withdrawal', status: 'completed', amount_out: '49.1', external_transaction_id: 'bank-77' } },
    });
    assert.equal(callback.status, 204);

    const list = await h.request('GET', '/api/ramps', { token: user.token });
    const ramp = list.body.items.find((r: { id: string }) => r.id === id);
    assert.equal(ramp.status, 'completed');
    assert.equal(ramp.amountOut, '49.1');
    assert.equal(ramp.anchorConfirmed, true);
    assert.ok(ramp.completedAt);

    // After the anchor reported, the client can no longer rewrite the status.
    const rewrite = await h.request('PATCH', `/api/ramps/${id}`, {
      token: user.token,
      body: { transaction: { id: 'anchor-tx-1', status: 'pending_anchor' } },
    });
    assert.equal(rewrite.body.status, 'completed');
  });

  it('rejects callbacks with an unknown token or a mismatched transaction', async () => {
    const user = await newWallet();
    const created = await h.request('POST', '/api/ramps', {
      token: user.token,
      body: { anchorDomain: 'testanchor.stellar.org', kind: 'DEPOSIT', assetCode: 'USDC' },
    });
    await h.request('PATCH', `/api/ramps/${created.body.ramp.id}`, { token: user.token, body: { anchorTxId: 'tx-a' } });
    const path = new URL(created.body.callbackUrl).pathname;
    const mismatch = await h.request('POST', path, { body: { transaction: { id: 'tx-b', status: 'completed' } } });
    assert.equal(mismatch.status, 409);
    const unknown = await h.request('POST', `/api/ramps/callback/${'A'.repeat(43)}`, {
      body: { transaction: { id: 'tx-a', status: 'completed' } },
    });
    assert.equal(unknown.status, 404);
    const badStatus = await h.request('POST', path, { body: { transaction: { id: 'tx-a', status: 'stolen' } } });
    assert.equal(badStatus.status, 400);
  });

  it('validates input and keeps ramps private', async () => {
    const owner = await newWallet();
    const stranger = await newWallet();
    const bad = await h.request('POST', '/api/ramps', {
      token: owner.token,
      body: { anchorDomain: 'https://evil.example/path', kind: 'DEPOSIT', assetCode: 'USDC' },
    });
    assert.equal(bad.status, 400);
    const created = await h.request('POST', '/api/ramps', {
      token: owner.token,
      body: { anchorDomain: 'testanchor.stellar.org', kind: 'DEPOSIT', assetCode: 'USDC' },
    });
    assert.equal(
      (await h.request('PATCH', `/api/ramps/${created.body.ramp.id}`, { token: stranger.token, body: { anchorTxId: 'x' } })).status,
      403,
    );
  });
});

describe('admin payments view', () => {
  it('lists payments and ramps, reports counts, and is admin-only', async () => {
    const user = await newWallet();
    h.treasury.receive.set(user.address, 'needs_trustline');
    const { checkout } = await createTopUp(user.token);
    await sendWebhook(orderPaid(checkout.id));

    const adminToken = await h.login(h.admin);
    assert.equal((await h.request('GET', '/api/admin/payments', { token: user.token })).status, 403);
    const list = await h.request('GET', `/api/admin/payments?status=AWAITING_TRUSTLINE&address=${user.address}`, {
      token: adminToken,
    });
    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].checkoutId, checkout.id);

    const overview = await h.request('GET', '/api/admin/overview', { token: adminToken });
    assert.ok(overview.body.counts.paymentsNeedingAttention >= 1);
    assert.equal(overview.body.payments.cardEnabled, true);
    assert.equal(overview.body.payments.treasury, h.treasury.publicKey);

    const ramps = await h.request('GET', '/api/admin/ramps', { token: adminToken });
    assert.equal(ramps.status, 200);
    assert.ok(Array.isArray(ramps.body.items));

    const retryNoReason = await h.request('POST', `/api/admin/payments/${list.body.items[0].id}/retry`, {
      token: adminToken,
      body: {},
    });
    assert.equal(retryNoReason.status, 400);
  });
});
