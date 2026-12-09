import assert from 'node:assert/strict';
import {
  buildOutgoingWebhookHeaders,
  decryptCustomHeaders,
  encryptCustomHeaders,
  redactCustomHeadersForLog,
  validateCustomHeaders
} from '../services/webhook.service';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const key = 'unit-test-master-encryption-key-2026';

test('encrypts and decrypts custom headers with AES-256-GCM without storing plaintext', () => {
  const raw = {
    Authorization: 'Bearer super_secret_token_123',
    'X-Custom-Auth': 'tenant-xyz'
  };
  const encrypted = encryptCustomHeaders(raw, key);
  assert.equal(encrypted.Authorization.alg, 'aes-256-gcm');
  assert.notEqual(encrypted.Authorization.ciphertext, raw.Authorization);
  assert.ok(!JSON.stringify(encrypted).includes('super_secret_token_123'));

  const decrypted = decryptCustomHeaders(encrypted, key);
  assert.deepEqual(decrypted, raw);
});

test('detects tampered AES-256-GCM ciphertext or wrong key', () => {
  const encrypted = encryptCustomHeaders({ 'X-Api-Key': 'secret-val' }, key);
  assert.throws(() => decryptCustomHeaders(encrypted, 'wrong-key'));

  const tampered = {
    'X-Api-Key': {
      ...encrypted['X-Api-Key'],
      ciphertext: Buffer.from('tampered').toString('base64')
    }
  };
  assert.throws(() => decryptCustomHeaders(tampered, key));
});

test('injects decrypted custom headers into outgoing webhook requests', () => {
  const encrypted = encryptCustomHeaders(
    { Authorization: 'Bearer tok_abc', 'X-Tenant': 'acme' },
    key
  );
  const outgoing = buildOutgoingWebhookHeaders({
    signatureHeader: 't=123,v1=deadbeef',
    encryptedCustomHeaders: encrypted,
    keySecret: key
  });
  assert.equal(outgoing['Content-Type'], 'application/json');
  assert.equal(outgoing.Authorization, 'Bearer tok_abc');
  assert.equal(outgoing['X-Tenant'], 'acme');
  assert.equal(outgoing['StormSale-Signature'], 't=123,v1=deadbeef');
});

test('redacts sensitive header values for logging', () => {
  const redacted = redactCustomHeadersForLog({
    Authorization: 'Bearer live_secret',
    'X-Custom-Auth': 'abc123'
  });
  assert.deepEqual(redacted, {
    Authorization: '[REDACTED]',
    'X-Custom-Auth': '[REDACTED]'
  });
  assert.ok(!JSON.stringify(redacted).includes('live_secret'));
});

test('rejects malformed headers, reserved headers, and CRLF injection', () => {
  assert.throws(() => validateCustomHeaders('not-an-object'), /JSON object/);
  assert.throws(() => validateCustomHeaders(['arr']), /JSON object/);
  assert.throws(() => validateCustomHeaders({ 'Bad Header!': 'val' }), /Invalid HTTP header/);
  assert.throws(() => validateCustomHeaders({ 'StormSale-Signature': 'spoof' }), /reserved/);
  assert.throws(() => validateCustomHeaders({ 'X-Auth': 'val\r\nInjected: 1' }), /CR\/LF/);
});

console.log(`ALL ${passed} TESTS PASSED`);
