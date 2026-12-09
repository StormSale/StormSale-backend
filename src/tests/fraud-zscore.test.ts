import assert from 'node:assert/strict';
import {
  calculateVelocityBaseline,
  computeVelocityZScore,
  FALLBACK_MEAN_VELOCITY,
  FALLBACK_STD_DEV,
} from '../services/fraud.service';

// Test 1: Fallback when sample size < 10
const smallBaseline = calculateVelocityBaseline([1, 2, 3, 4, 5]);
assert.equal(smallBaseline.usedFallback, true);
assert.equal(smallBaseline.mean, FALLBACK_MEAN_VELOCITY);
assert.equal(smallBaseline.stdDev, FALLBACK_STD_DEV);
assert.equal(smallBaseline.sampleSize, 5);

// Test 2: Accurate dynamic mu and sigma when sample size >= 10
const samples = [10, 12, 10, 14, 12, 10, 12, 14, 12, 14]; // mean = 12, variance = 2.4, stdDev = 1.5492
const dynBaseline = calculateVelocityBaseline(samples);
assert.equal(dynBaseline.usedFallback, false);
assert.equal(dynBaseline.mean, 12);
assert.ok(Math.abs(dynBaseline.stdDev - 1.5492) < 0.001);

// Test 3: Z-score >= 3.0 triggers anomaly threshold
const zHigh = computeVelocityZScore(17, dynBaseline.mean, dynBaseline.stdDev);
assert.ok(zHigh >= 3.0, `Expected Z >= 3.0, got ${zHigh}`);

// Test 4: Normal velocity stays below anomaly threshold
const zNormal = computeVelocityZScore(13, dynBaseline.mean, dynBaseline.stdDev);
assert.ok(zNormal < 2.0, `Expected Z < 2.0, got ${zNormal}`);

// Test 5: Zero-variance constant samples safely fall back to non-zero stdDev
const flatBaseline = calculateVelocityBaseline([5, 5, 5, 5, 5, 5, 5, 5, 5, 5]);
assert.equal(flatBaseline.usedFallback, true);
assert.equal(flatBaseline.mean, 5);
assert.equal(flatBaseline.stdDev, FALLBACK_STD_DEV);

console.log('fraud-zscore.test.ts: 5/5 assertions PASSED');
