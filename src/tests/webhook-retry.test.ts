import assert from 'node:assert/strict';
import {
  MAX_WEBHOOK_RETRY_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_SECONDS,
  evaluateDeliveryAttempt,
  getRetryDelaySeconds,
  isSuccessfulHttpStatus
} from '../services/webhook.service';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const baseNow = new Date('2026-12-09T10:00:00.000Z');

test('retry schedule matches 1m, 5m, 30m, 2h, 8h (5 attempts)', () => {
  assert.deepEqual([...WEBHOOK_RETRY_DELAYS_SECONDS], [60, 300, 1800, 7200, 28800]);
  assert.equal(MAX_WEBHOOK_RETRY_ATTEMPTS, 5);
  assert.equal(getRetryDelaySeconds(1), 60);
  assert.equal(getRetryDelaySeconds(2), 300);
  assert.equal(getRetryDelaySeconds(3), 1800);
  assert.equal(getRetryDelaySeconds(4), 7200);
  assert.equal(getRetryDelaySeconds(5), 28800);
  assert.equal(getRetryDelaySeconds(6), null);
});

test('2xx HTTP response terminates retry schedule and marks delivered', () => {
  assert.equal(isSuccessfulHttpStatus(200), true);
  assert.equal(isSuccessfulHttpStatus(204), true);
  assert.equal(isSuccessfulHttpStatus(500), false);

  const res = evaluateDeliveryAttempt({
    previousAttempts: 2,
    httpStatus: 202,
    now: baseNow
  });
  assert.equal(res.status, 'delivered');
  assert.equal(res.attemptCount, 3);
  assert.equal(res.nextRetryAt, null);
  assert.equal(res.lastError, null);
  assert.equal(res.deliveredAt?.getTime(), baseNow.getTime());
});

test('consecutive failures schedule exponential backoff delays', () => {
  const expectedDelays = [60, 300, 1800, 7200];
  for (let i = 0; i < expectedDelays.length; i += 1) {
    const res = evaluateDeliveryAttempt({
      previousAttempts: i,
      httpStatus: 503,
      now: baseNow
    });
    assert.equal(res.status, 'retrying');
    assert.equal(res.attemptCount, i + 1);
    assert.ok(res.nextRetryAt);
    assert.equal(res.nextRetryAt.getTime() - baseNow.getTime(), expectedDelays[i] * 1000);
    assert.match(res.lastError || '', /503/);
  }
});

test('reaching max attempts transitions delivery status to failed with null nextRetryAt', () => {
  const res = evaluateDeliveryAttempt({
    previousAttempts: 4,
    httpStatus: 500,
    now: baseNow
  });
  assert.equal(res.attemptCount, 5);
  assert.equal(res.status, 'failed');
  assert.equal(res.nextRetryAt, null);
  assert.equal(res.deliveredAt, null);
});

test('handles network timeout errors without HTTP status', () => {
  const res = evaluateDeliveryAttempt({
    previousAttempts: 0,
    errorMessage: 'ECONNREFUSED',
    now: baseNow
  });
  assert.equal(res.status, 'retrying');
  assert.equal(res.lastError, 'ECONNREFUSED');
  assert.equal(res.nextRetryAt?.getTime(), baseNow.getTime() + 60 * 1000);
});

console.log(`ALL ${passed} TESTS PASSED`);
