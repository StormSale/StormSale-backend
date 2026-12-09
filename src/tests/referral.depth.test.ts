import assert from "assert";
import type { Request, Response } from "express";
import { ReferralService } from "../services/referral.service";
import { ReferralController } from "../controllers/referral.controller";

interface MockRes {
  statusCode: number;
  body: unknown;
  status: (code: number) => MockRes;
  json: (payload: unknown) => MockRes;
}

function createMockRes(): MockRes {
  return {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
}

async function runTests() {
  const service = new ReferralService();
  const controller = new ReferralController();

  const master = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const tier1 = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  const tier2 = "GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
  const tier3 = "GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";

  const rel1 = await service.registerReferral({ recruiterAddress: master, childAddress: tier1 });
  assert.strictEqual(rel1.tier, 1, "Direct recruit under master must be tier 1");

  const rel2 = await service.registerReferral({ recruiterAddress: tier1, childAddress: tier2 });
  assert.strictEqual(rel2.tier, 2, "Sub-affiliate recruited by Tier 1 must be tier 2");

  let serviceError: string | null = null;
  try {
    await service.registerReferral({ recruiterAddress: tier2, childAddress: tier3 });
  } catch (err) {
    serviceError = (err as Error).message;
  }
  assert.strictEqual(serviceError, "Maximum 2-tier referral depth reached");

  const req = { body: { recruiterAddress: tier2, childAddress: tier3 } } as unknown as Request;
  const res = createMockRes();
  await controller.registerReferral(req, res as unknown as Response);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual((res.body as { error?: string })?.error, "Maximum 2-tier referral depth reached");

  console.log("✔ Referral tree 2-tier depth limiter tests passed (5 assertions)");
}

runTests().catch((err) => { console.error(err); process.exit(1); });
