import assert from 'node:assert/strict';
import {
  buildRefillEscrowParams,
  canApproveBudgetIncrease,
  evaluateBudgetDecision
} from '../services/campaign.service';

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed += 1; console.log(`PASS: ${name}`); }

test('only FINANCE and ADMIN roles can approve budget requests', () => {
  assert.equal(canApproveBudgetIncrease('FINANCE'), true);
  assert.equal(canApproveBudgetIncrease('ADMIN'), true);
  assert.equal(canApproveBudgetIncrease('MARKETING_MANAGER'), false);
  assert.equal(canApproveBudgetIncrease('EDITOR'), false);
  assert.equal(canApproveBudgetIncrease('VIEWER'), false);
});

test('non-finance member is rejected with Forbidden error', () => {
  assert.throws(
    () =>
      evaluateBudgetDecision({
        currentStatus: 'pending',
        approverRole: 'MARKETING_MANAGER',
        decision: 'approved'
      }),
    /Forbidden/
  );
});

test('approved request generates Soroban refill_escrow parameters with stroops', () => {
  const decision = evaluateBudgetDecision({
    currentStatus: 'pending',
    approverRole: 'FINANCE',
    decision: 'approved'
  });
  assert.equal(decision.status, 'approved');

  const params = buildRefillEscrowParams({
    campaignOnChainId: 'CAMP_ONCHAIN_42',
    requestedAmount: 125.5,
    currency: 'XLM',
    approverWallet: 'G' + 'F'.repeat(55)
  });
  assert.equal(params.method, 'refill_escrow');
  assert.equal(params.amountStroops, '1255000000');
  assert.equal(params.campaignOnChainId, 'CAMP_ONCHAIN_42');
});

test('rejection persists note and rejects empty rejection note', () => {
  const rej = evaluateBudgetDecision({
    currentStatus: 'pending',
    approverRole: 'ADMIN',
    decision: 'rejected',
    rejectionNote: 'Exceeds Q4 marketing allocation'
  });
  assert.equal(rej.status, 'rejected');
  assert.equal(rej.rejectionNote, 'Exceeds Q4 marketing allocation');

  assert.throws(
    () =>
      evaluateBudgetDecision({
        currentStatus: 'pending',
        approverRole: 'FINANCE',
        decision: 'rejected',
        rejectionNote: '   '
      }),
    /rejectionNote/
  );
});

test('prevents double-approving an already approved or rejected request', () => {
  assert.throws(
    () =>
      evaluateBudgetDecision({
        currentStatus: 'approved',
        approverRole: 'FINANCE',
        decision: 'approved'
      }),
    /already approved/
  );
});

console.log(`ALL ${passed} TESTS PASSED`);
