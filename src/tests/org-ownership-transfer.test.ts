import assert from 'node:assert/strict';
import {
  OWNERSHIP_TRANSFER_TTL_MS,
  isOwnershipTransferExpired,
  validateTransferCancel,
  validateTransferClaim,
  validateTransferInitiation
} from '../services/organization.service';

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed += 1; console.log(`PASS: ${name}`); }

const owner = 'G' + 'A'.repeat(55);
const nominee = 'G' + 'B'.repeat(55);
const stranger = 'G' + 'C'.repeat(55);
const now = new Date('2026-12-09T12:00:00.000Z');

test('only current owner can initiate transfer to a different wallet', () => {
  const res = validateTransferInitiation({ id: 'org-1', ownerAddress: owner }, owner, nominee);
  assert.equal(res.newOwnerLower, nominee.toLowerCase());
  assert.throws(() => validateTransferInitiation({ id: 'org-1', ownerAddress: owner }, stranger, nominee), /Forbidden/);
  assert.throws(() => validateTransferInitiation({ id: 'org-1', ownerAddress: owner }, owner, owner), /different/);
});

test('nominated pending owner can claim within 72 hours', () => {
  const res = validateTransferClaim(
    { id: 'org-1', ownerAddress: owner, pendingOwnerAddress: nominee, transferInitiatedAt: now },
    nominee,
    new Date(now.getTime() + 24 * 3600 * 1000)
  );
  assert.equal(res.newOwnerLower, nominee.toLowerCase());
  assert.equal(res.previousOwnerLower, owner.toLowerCase());
});

test('non-nominated wallet cannot claim ownership transfer', () => {
  assert.throws(
    () =>
      validateTransferClaim(
        { id: 'org-1', ownerAddress: owner, pendingOwnerAddress: nominee, transferInitiatedAt: now },
        stranger,
        now
      ),
    /Forbidden/
  );
});

test('unclaimed transfer expires automatically after 72 hours', () => {
  const expiredAt = new Date(now.getTime() + OWNERSHIP_TRANSFER_TTL_MS + 1000);
  assert.equal(isOwnershipTransferExpired(now, expiredAt), true);
  assert.throws(
    () =>
      validateTransferClaim(
        { id: 'org-1', ownerAddress: owner, pendingOwnerAddress: nominee, transferInitiatedAt: now },
        nominee,
        expiredAt
      ),
    /72h/
  );
});

test('only current owner can cancel a pending transfer', () => {
  assert.doesNotThrow(() =>
    validateTransferCancel(
      { id: 'org-1', ownerAddress: owner, pendingOwnerAddress: nominee, transferInitiatedAt: now },
      owner
    )
  );
  assert.throws(
    () =>
      validateTransferCancel(
        { id: 'org-1', ownerAddress: owner, pendingOwnerAddress: nominee, transferInitiatedAt: now },
        nominee
      ),
    /Forbidden/
  );
});

console.log(`ALL ${passed} TESTS PASSED`);
