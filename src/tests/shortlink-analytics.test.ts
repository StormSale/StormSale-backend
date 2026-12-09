import assert from 'node:assert/strict';
import { fillTimeseriesBuckets } from '../services/shortlink.service';

// 1. Hourly gap-filling
const hourly = fillTimeseriesBuckets(
  [
    { bucket: '2026-12-09T10:00:00.000Z', clicksCount: BigInt(12), uniqueIps: BigInt(9) },
    { bucket: '2026-12-09T12:00:00.000Z', clicksCount: BigInt(4), uniqueIps: BigInt(3) },
  ],
  'hour',
  new Date('2026-12-09T10:00:00.000Z'),
  new Date('2026-12-09T12:00:00.000Z')
);
assert.equal(hourly.length, 3);
assert.deepEqual(hourly[0], { timestamp: '2026-12-09T10:00:00.000Z', clicksCount: 12, uniqueIps: 9 });
assert.deepEqual(hourly[1], { timestamp: '2026-12-09T11:00:00.000Z', clicksCount: 0, uniqueIps: 0 });
assert.deepEqual(hourly[2], { timestamp: '2026-12-09T12:00:00.000Z', clicksCount: 4, uniqueIps: 3 });

// 2. Daily gap-filling
const daily = fillTimeseriesBuckets(
  [{ bucket: '2026-12-08T00:00:00.000Z', clicksCount: 5, uniqueIps: 4 }],
  'day',
  new Date('2026-12-07T00:00:00.000Z'),
  new Date('2026-12-09T00:00:00.000Z')
);
assert.equal(daily.length, 3);
assert.equal(daily[0].clicksCount, 0);
assert.equal(daily[1].clicksCount, 5);
assert.equal(daily[2].clicksCount, 0);

// 3. Monthly gap-filling
const monthly = fillTimeseriesBuckets(
  [],
  'month',
  new Date('2026-10-01T00:00:00.000Z'),
  new Date('2026-12-01T00:00:00.000Z')
);
assert.equal(monthly.length, 3);
assert.equal(monthly[1].timestamp, '2026-11-01T00:00:00.000Z');
assert.equal(monthly[1].uniqueIps, 0);

console.log('shortlink-analytics.test.ts: ALL assertions PASSED');
