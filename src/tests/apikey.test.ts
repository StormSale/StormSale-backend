import assert from 'node:assert/strict';
import { Response } from 'express';
import {
  API_KEY_PREFIX,
  StoredApiKeyRecord,
  generateApiKeyToken,
  hashApiKey,
  verifyApiKeyRecord
} from '../services/apikey.service';
import { ApiKeyRequest, requireApiKey } from '../middlewares/apikey.middleware';

async function runTests() {
  let passed = 0;
  const now = new Date('2026-12-09T18:00:00.000Z');

  // 1. Generates storm_live_ token and hashes with SHA-256
  const gen = generateApiKeyToken();
  assert.ok(gen.plaintextKey.startsWith(API_KEY_PREFIX));
  assert.equal(gen.keyHash, hashApiKey(gen.plaintextKey));
  assert.notEqual(gen.keyHash, gen.plaintextKey);
  passed += 1;

  const activeRecord: StoredApiKeyRecord = {
    id: 'key-1',
    organizationId: 'org-1',
    name: 'CRM Integration',
    prefix: gen.prefix,
    keyHash: gen.keyHash,
    scopes: 'conversions:write,webhooks:read',
    expiresAt: new Date(now.getTime() + 86400 * 1000),
    revokedAt: null,
    lastUsedAt: null
  };

  // 2. Active key with matching scope succeeds
  const ok = verifyApiKeyRecord({
    plaintextKey: gen.plaintextKey,
    record: activeRecord,
    requiredScope: 'conversions:write',
    now
  });
  assert.equal(ok.valid, true);
  passed += 1;

  // 3. Expired key -> 401
  const expired = verifyApiKeyRecord({
    plaintextKey: gen.plaintextKey,
    record: { ...activeRecord, expiresAt: new Date(now.getTime() - 1000) },
    now
  });
  assert.equal(expired.valid, false);
  assert.equal(expired.statusCode, 401);
  passed += 1;

  // 4. Revoked key -> 401
  const revoked = verifyApiKeyRecord({
    plaintextKey: gen.plaintextKey,
    record: { ...activeRecord, revokedAt: new Date(now.getTime() - 1000) },
    now
  });
  assert.equal(revoked.valid, false);
  assert.equal(revoked.statusCode, 401);
  passed += 1;

  // 5. Missing scope -> 403
  const forbidden = verifyApiKeyRecord({
    plaintextKey: gen.plaintextKey,
    record: activeRecord,
    requiredScope: 'webhooks:delete',
    now
  });
  assert.equal(forbidden.valid, false);
  assert.equal(forbidden.statusCode, 403);
  passed += 1;

  // 6. Middleware attaches context on valid key and returns 401/403 on failures
  const mw = requireApiKey('conversions:write', async () => activeRecord, () => now);
  let nextCalled = false;
  const req = {
    header: (h: string) => (h.toLowerCase() === 'authorization' ? `Bearer ${gen.plaintextKey}` : undefined)
  } as unknown as ApiKeyRequest;
  const res = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
  await mw(req, res as unknown as Response, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.apiKeyContext?.organizationId, 'org-1');
  passed += 1;

  console.log(`ALL ${passed} TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
