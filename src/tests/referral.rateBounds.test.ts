import assert from 'assert';
import { Request, Response } from 'express';
import { ReferralController, registerReferralSchema } from '../controllers/referral.controller';

const VALID_RECRUITER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const VALID_CHILD = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB222';

function createMockRes() {
  let statusCode = 0;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

async function runTests() {
  console.log('Running override commission rate bounds validation tests (#41)...');
  const controller = new ReferralController();

  // 1. Rejects overrideRatePercent exceeding directCommissionRatePercent
  {
    const req = {
      body: {
        recruiterAddress: VALID_RECRUITER,
        childAddress: VALID_CHILD,
        overrideRatePercent: 12,
        directCommissionRatePercent: 10,
      },
    } as Request;
    const mock = createMockRes();
    await controller.registerReferral(req, mock.res);
    assert.strictEqual(mock.getStatus(), 400, 'Expected HTTP 400 when override > direct');
    const payload = mock.getBody() as { error: Array<{ message: string }> };
    assert.ok(Array.isArray(payload.error), 'Expected Zod validation issues array');
    assert.match(payload.error[0].message, /cannot exceed directCommissionRatePercent/);
  }

  // 2. Rejects overrideRatePercent exceeding default directCommissionRatePercent (8.0) when omitted
  {
    const result = registerReferralSchema.safeParse({
      recruiterAddress: VALID_RECRUITER,
      childAddress: VALID_CHILD,
      overrideRatePercent: 10,
    });
    assert.strictEqual(result.success, false, 'Expected failure when override (10) > default direct (8)');
  }

  // 3. Rejects negative overrideRatePercent with HTTP 400
  {
    const req = {
      body: {
        recruiterAddress: VALID_RECRUITER,
        childAddress: VALID_CHILD,
        overrideRatePercent: -1,
        directCommissionRatePercent: 10,
      },
    } as Request;
    const mock = createMockRes();
    await controller.registerReferral(req, mock.res);
    assert.strictEqual(mock.getStatus(), 400, 'Expected HTTP 400 for negative overrideRatePercent');
  }

  // 4. Rejects negative directCommissionRatePercent with HTTP 400
  {
    const req = {
      body: {
        recruiterAddress: VALID_RECRUITER,
        childAddress: VALID_CHILD,
        overrideRatePercent: 0,
        directCommissionRatePercent: -5,
      },
    } as Request;
    const mock = createMockRes();
    await controller.registerReferral(req, mock.res);
    assert.strictEqual(mock.getStatus(), 400, 'Expected HTTP 400 for negative directCommissionRatePercent');
  }

  // 5. Rejects combined overrideRatePercent + directCommissionRatePercent > 100 with HTTP 400
  {
    const req = {
      body: {
        recruiterAddress: VALID_RECRUITER,
        childAddress: VALID_CHILD,
        overrideRatePercent: 45,
        directCommissionRatePercent: 60,
      },
    } as Request;
    const mock = createMockRes();
    await controller.registerReferral(req, mock.res);
    assert.strictEqual(mock.getStatus(), 400, 'Expected HTTP 400 when override + direct > 100');
    const payload = mock.getBody() as { error: Array<{ message: string }> };
    assert.match(payload.error[0].message, /cannot exceed 100%/);
  }

  // 6. Rejects overrideRatePercent > 50% cap
  {
    const result = registerReferralSchema.safeParse({
      recruiterAddress: VALID_RECRUITER,
      childAddress: VALID_CHILD,
      overrideRatePercent: 51,
      directCommissionRatePercent: 49,
    });
    assert.strictEqual(result.success, false, 'Expected failure when override > 50%');
  }

  // 7. Accepts valid boundary rates (0/0, 50/50, 2/8, defaults)
  const validCases = [
    { overrideRatePercent: 0, directCommissionRatePercent: 0 },
    { overrideRatePercent: 50, directCommissionRatePercent: 50 },
    { overrideRatePercent: 2, directCommissionRatePercent: 8 },
    { overrideRatePercent: 15, directCommissionRatePercent: 25 },
    {},
  ];

  for (const rates of validCases) {
    const result = registerReferralSchema.safeParse({
      recruiterAddress: VALID_RECRUITER,
      childAddress: VALID_CHILD,
      ...rates,
    });
    assert.strictEqual(result.success, true, `Expected valid rates to pass: ${JSON.stringify(rates)}`);
  }

  console.log('ALL OVERRIDE RATE BOUNDS TESTS PASSED (7/7)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
