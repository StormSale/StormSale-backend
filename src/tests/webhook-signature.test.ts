import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  WEBHOOK_SIGNATURE_HEADER,
  buildSignatureHeader,
  computeWebhookSignature,
  parseSignatureHeader,
  verifyWebhookSignature
} from '../services/webhook.service';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const secret = 'whsec_test_secret_0123456789abcdef';
const payload = { event: 'conversion.created', amount: 42.5, campaignId: 'camp-1' };
const ts = 1765315200;

test('formats StormSale-Signature header with t and v1', () => {
  const signed = buildSignatureHeader(secret, payload, ts);
  assert.equal(signed.headerName, WEBHOOK_SIGNATURE_HEADER);
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${ts}.${JSON.stringify(payload)}`)
    .digest('hex');
  assert.equal(signed.signature, expected);
  assert.equal(signed.headerValue, `t=${ts},v1=${expected}`);
});

test('verifies valid timestamped webhook signature', () => {
  const signed = buildSignatureHeader(secret, payload, ts);
  const res = verifyWebhookSignature({
    payload,
    header: signed.headerValue,
    secret,
    nowSeconds: ts + 60
  });
  assert.equal(res.valid, true);
  assert.equal(res.timestamp, ts);
});

test('rejects tampered payload', () => {
  const signed = buildSignatureHeader(secret, payload, ts);
  const res = verifyWebhookSignature({
    payload: { ...payload, amount: 999.99 },
    header: signed.headerValue,
    secret,
    nowSeconds: ts + 10
  });
  assert.equal(res.valid, false);
  assert.match(res.reason || '', /mismatch/i);
});

test('rejects wrong secret', () => {
  const signed = buildSignatureHeader(secret, payload, ts);
  const res = verifyWebhookSignature({
    payload,
    header: signed.headerValue,
    secret: 'whsec_wrong_secret',
    nowSeconds: ts + 10
  });
  assert.equal(res.valid, false);
});

test('rejects replayed signature outside tolerance window', () => {
  const signed = buildSignatureHeader(secret, payload, ts);
  const res = verifyWebhookSignature({
    payload,
    header: signed.headerValue,
    secret,
    toleranceSeconds: 300,
    nowSeconds: ts + 301
  });
  assert.equal(res.valid, false);
  assert.match(res.reason || '', /tolerance/i);
});

test('rejects malformed signature headers', () => {
  assert.equal(parseSignatureHeader('invalid-header'), null);
  assert.equal(parseSignatureHeader('t=abc,v1=deadbeef'), null);
  const res = verifyWebhookSignature({
    payload,
    header: 't=123',
    secret,
    nowSeconds: 123
  });
  assert.equal(res.valid, false);
});

test('computes deterministic HMAC for raw string payloads', () => {
  const raw = JSON.stringify(payload);
  assert.equal(
    computeWebhookSignature(secret, ts, raw),
    computeWebhookSignature(secret, ts, payload)
  );
});

console.log(`ALL ${passed} TESTS PASSED`);
