import assert from 'node:assert/strict';
import {
  DEFAULT_GRACE_PERIOD_HOURS,
  computeGraceExpiry,
  computePayloadHmac,
  generateWebhookSecret,
  getActiveVerificationSecrets,
  verifyDualSecretSignature
} from '../services/webhook.service';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const now = new Date('2026-12-09T12:00:00.000Z');
const oldSecret = generateWebhookSecret();
const newSecret = generateWebhookSecret();
const payload = { event: 'conversion.created', id: 'conv-42' };
const ts = Math.floor(now.getTime() / 1000);

test('generateWebhookSecret creates unique whsec_-prefixed keys', () => {
  assert.match(oldSecret, /^whsec_[0-9a-f]{48}$/);
  assert.match(newSecret, /^whsec_[0-9a-f]{48}$/);
  assert.notEqual(oldSecret, newSecret);
});

test('computeGraceExpiry defaults to 24 hours and validates bounds', () => {
  const exp = computeGraceExpiry(DEFAULT_GRACE_PERIOD_HOURS, now);
  assert.equal(exp.getTime() - now.getTime(), 24 * 3600 * 1000);
  assert.throws(() => computeGraceExpiry(0, now));
  assert.throws(() => computeGraceExpiry(200, now));
});

test('accepts both current and previous secret during active grace window', () => {
  const expiresAt = computeGraceExpiry(24, now);
  const endpoint = { secret: newSecret, previousSecret: oldSecret, secretExpiresAt: expiresAt };

  const active = getActiveVerificationSecrets(endpoint, new Date(now.getTime() + 3600 * 1000));
  assert.deepEqual(active, [newSecret, oldSecret]);

  const sigNew = computePayloadHmac(newSecret, ts, payload);
  const resNew = verifyDualSecretSignature({
    payload,
    timestamp: ts,
    signature: sigNew,
    endpoint,
    now: new Date(now.getTime() + 3600 * 1000)
  });
  assert.deepEqual(resNew, { valid: true, matchedKey: 'current' });

  const sigOld = computePayloadHmac(oldSecret, ts, payload);
  const resOld = verifyDualSecretSignature({
    payload,
    timestamp: ts,
    signature: sigOld,
    endpoint,
    now: new Date(now.getTime() + 3600 * 1000)
  });
  assert.deepEqual(resOld, { valid: true, matchedKey: 'previous' });
});

test('rejects previous secret once grace window expires while accepting current secret', () => {
  const expiresAt = computeGraceExpiry(24, now);
  const afterExpiry = new Date(expiresAt.getTime() + 1000);
  const endpoint = { secret: newSecret, previousSecret: oldSecret, secretExpiresAt: expiresAt };

  assert.deepEqual(getActiveVerificationSecrets(endpoint, afterExpiry), [newSecret]);

  const sigOld = computePayloadHmac(oldSecret, ts, payload);
  const resOld = verifyDualSecretSignature({
    payload,
    timestamp: ts,
    signature: sigOld,
    endpoint,
    now: afterExpiry
  });
  assert.deepEqual(resOld, { valid: false, matchedKey: null });

  const sigNew = computePayloadHmac(newSecret, ts, payload);
  const resNew = verifyDualSecretSignature({
    payload,
    timestamp: ts,
    signature: sigNew,
    endpoint,
    now: afterExpiry
  });
  assert.deepEqual(resNew, { valid: true, matchedKey: 'current' });
});

test('rejects unknown or tampered signatures', () => {
  const endpoint = {
    secret: newSecret,
    previousSecret: oldSecret,
    secretExpiresAt: computeGraceExpiry(24, now)
  };
  const badSig = computePayloadHmac('whsec_unrelated', ts, payload);
  const res = verifyDualSecretSignature({
    payload,
    timestamp: ts,
    signature: badSig,
    endpoint,
    now
  });
  assert.deepEqual(res, { valid: false, matchedKey: null });
});

console.log(`ALL ${passed} TESTS PASSED`);
