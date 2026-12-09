import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  createTransferAgreement,
  decodeStellarPublicKey,
  encodeStellarPublicKey,
  verifyMutualTransferSignatures
} from '../services/referral.service';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function generateStellarWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPub = spki.subarray(spki.length - 32);
  const address = encodeStellarPublicKey(rawPub);
  return { address, privateKey, rawPub };
}

function signMsg(privateKey: crypto.KeyObject, message: string): string {
  return crypto.sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64');
}

const oldWallet = generateStellarWallet();
const newWallet = generateStellarWallet();
const thirdWallet = generateStellarWallet();
const childWallet = generateStellarWallet();
const now = new Date('2026-12-09T18:00:00.000Z');

test('encodes and decodes Stellar Ed25519 G-addresses with CRC16 checksum', () => {
  assert.match(oldWallet.address, /^G[A-Z2-7]{55}$/);
  assert.deepEqual(decodeStellarPublicKey(oldWallet.address), oldWallet.rawPub);
  assert.throws(() => decodeStellarPublicKey('G' + 'A'.repeat(55)), /checksum/);
});

test('verifies valid mutual Ed25519 signatures from both old and new recruiters', () => {
  const agreement = createTransferAgreement(
    {
      oldRecruiterAddress: oldWallet.address,
      newRecruiterAddress: newWallet.address,
      childAddresses: [childWallet.address]
    },
    now
  );

  const oldSig = signMsg(oldWallet.privateKey, agreement.canonicalMessage);
  const newSig = signMsg(newWallet.privateKey, agreement.canonicalMessage);

  const res = verifyMutualTransferSignatures(
    {
      transferId: agreement.transferId,
      oldRecruiterAddress: agreement.oldRecruiterAddress,
      newRecruiterAddress: agreement.newRecruiterAddress,
      childAddresses: agreement.childAddresses,
      expiresAt: agreement.expiresAt,
      oldRecruiterSignature: oldSig,
      newRecruiterSignature: newSig
    },
    new Date(now.getTime() + 60_000)
  );
  assert.equal(res.valid, true);
});

test('rejects transfer when old recruiter signature is forged by third party', () => {
  const agreement = createTransferAgreement(
    { oldRecruiterAddress: oldWallet.address, newRecruiterAddress: newWallet.address },
    now
  );
  const res = verifyMutualTransferSignatures(
    {
      ...agreement,
      oldRecruiterSignature: signMsg(thirdWallet.privateKey, agreement.canonicalMessage),
      newRecruiterSignature: signMsg(newWallet.privateKey, agreement.canonicalMessage)
    },
    now
  );
  assert.equal(res.valid, false);
  assert.match(res.reason || '', /old recruiter/i);
});

test('rejects transfer when new recruiter signature is invalid', () => {
  const agreement = createTransferAgreement(
    { oldRecruiterAddress: oldWallet.address, newRecruiterAddress: newWallet.address },
    now
  );
  const res = verifyMutualTransferSignatures(
    {
      ...agreement,
      oldRecruiterSignature: signMsg(oldWallet.privateKey, agreement.canonicalMessage),
      newRecruiterSignature: signMsg(oldWallet.privateKey, agreement.canonicalMessage)
    },
    now
  );
  assert.equal(res.valid, false);
  assert.match(res.reason || '', /new recruiter/i);
});

test('rejects expired transfer agreements and self-transfers', () => {
  assert.throws(
    () =>
      createTransferAgreement(
        { oldRecruiterAddress: oldWallet.address, newRecruiterAddress: oldWallet.address },
        now
      ),
    /different/
  );
  const agreement = createTransferAgreement(
    { oldRecruiterAddress: oldWallet.address, newRecruiterAddress: newWallet.address, ttlSeconds: 60 },
    now
  );
  const res = verifyMutualTransferSignatures(
    {
      ...agreement,
      oldRecruiterSignature: signMsg(oldWallet.privateKey, agreement.canonicalMessage),
      newRecruiterSignature: signMsg(newWallet.privateKey, agreement.canonicalMessage)
    },
    new Date(now.getTime() + 120_000)
  );
  assert.equal(res.valid, false);
  assert.match(res.reason || '', /expired/i);
});

console.log(`ALL ${passed} TESTS PASSED`);
