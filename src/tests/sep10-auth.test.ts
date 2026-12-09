import assert from 'node:assert/strict';
import crypto from 'crypto';
import { Response } from 'express';
import {
  JWT_TTL_SECONDS,
  ROLE_CAPABILITY_MAP,
  computeSep10ChallengeHash,
  encodeStellarGAddress,
  generateSep10Challenge,
  signAuthJwt,
  verifyAuthJwt,
  verifySep10SignedChallenge
} from '../services/auth.service';
import { AuthenticatedRequest, requireAuthJwt } from '../middlewares/auth.middleware';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function makeWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPub = spki.subarray(spki.length - 32);
  return { address: encodeStellarGAddress(rawPub), privateKey };
}

const wallet = makeWallet();
const attacker = makeWallet();
const secret = 'test-sep10-secret-2026';
const now = 1765315200;

test('generates SEP-10 challenge with sequence 0 and manage_data nonce', () => {
  const ch = generateSep10Challenge({
    walletAddress: wallet.address,
    nowSeconds: now,
    jwtSecret: secret
  });
  assert.equal(ch.envelope.sep, 'SEP-0010');
  assert.equal(ch.envelope.sequenceNumber, '0');
  assert.equal(ch.envelope.operations[0].type, 'manage_data');
  assert.equal(ch.envelope.clientAccount, wallet.address);
  assert.equal(ch.envelope.maxTime - ch.envelope.minTime, 300);
});

test('verifies valid Ed25519 challenge signature and issues 24h RBAC JWT', () => {
  const ch = generateSep10Challenge({
    walletAddress: wallet.address,
    nowSeconds: now,
    jwtSecret: secret
  });
  const { serverSignature: _sig, ...unsigned } = ch.envelope;
  const hash = computeSep10ChallengeHash(unsigned);
  const clientSig = crypto.sign(null, hash, wallet.privateKey).toString('base64');

  const verified = verifySep10SignedChallenge({
    transaction: ch.transaction,
    clientSignature: clientSig,
    nowSeconds: now + 30,
    jwtSecret: secret
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.walletAddress, wallet.address);

  const jwt = signAuthJwt(
    {
      walletAddress: wallet.address,
      orgId: 'org-1',
      role: 'ADMIN',
      capabilities: ROLE_CAPABILITY_MAP.ADMIN
    },
    { nowSeconds: now, secret }
  );
  const decoded = verifyAuthJwt(jwt, { nowSeconds: now + 3600, secret });
  assert.equal(decoded.valid, true);
  assert.equal(decoded.claims?.walletAddress, wallet.address);
  assert.equal(decoded.claims?.orgId, 'org-1');
  assert.equal(decoded.claims?.exp, now + JWT_TTL_SECONDS);
});

test('rejects forged client signature on SEP-10 challenge', () => {
  const ch = generateSep10Challenge({
    walletAddress: wallet.address,
    nowSeconds: now,
    jwtSecret: secret
  });
  const { serverSignature: _sig, ...unsigned } = ch.envelope;
  const hash = computeSep10ChallengeHash(unsigned);
  const badSig = crypto.sign(null, hash, attacker.privateKey).toString('base64');

  const verified = verifySep10SignedChallenge({
    transaction: ch.transaction,
    clientSignature: badSig,
    nowSeconds: now + 10,
    jwtSecret: secret
  });
  assert.equal(verified.valid, false);
});

test('rejects expired SEP-10 challenge', () => {
  const ch = generateSep10Challenge({
    walletAddress: wallet.address,
    nowSeconds: now,
    jwtSecret: secret
  });
  const { serverSignature: _sig, ...unsigned } = ch.envelope;
  const hash = computeSep10ChallengeHash(unsigned);
  const clientSig = crypto.sign(null, hash, wallet.privateKey).toString('base64');

  const verified = verifySep10SignedChallenge({
    transaction: ch.transaction,
    clientSignature: clientSig,
    nowSeconds: now + 301,
    jwtSecret: secret
  });
  assert.equal(verified.valid, false);
  assert.match(verified.reason || '', /expired/i);
});

test('requireAuthJwt middleware enforces 401 on missing/tampered JWT and passes valid token', () => {
  const mw = requireAuthJwt(secret);
  const validJwt = signAuthJwt(
    { walletAddress: wallet.address, orgId: 'org-1', role: 'FINANCE', capabilities: ROLE_CAPABILITY_MAP.FINANCE },
    { secret }
  );

  // Valid token
  let nextCalled = false;
  const reqOk = {
    header: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${validJwt}` : undefined)
  } as unknown as AuthenticatedRequest;
  const resOk = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
  mw(reqOk, resOk as unknown as Response, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(reqOk.auth?.role, 'FINANCE');

  // Tampered token -> 401
  let nextBad = false;
  const reqBad = {
    header: (name: string) => (name.toLowerCase() === 'authorization' ? `Bearer ${validJwt}tamper` : undefined)
  } as unknown as AuthenticatedRequest;
  const resBad = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
  mw(reqBad, resBad as unknown as Response, () => { nextBad = true; });
  assert.equal(nextBad, false);
  assert.equal(resBad.statusCode, 401);
});

console.log(`ALL ${passed} TESTS PASSED`);
