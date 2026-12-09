import assert from "assert";
import type { Request, Response } from "express";
import { RESERVED_SLUG_SET, isReservedSlug } from "../config/reservedWords";
import { ShortLinkController } from "../controllers/shortlink.controller";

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
  assert.ok(RESERVED_SLUG_SET.size >= 100, `Expected >= 100 reserved words, got ${RESERVED_SLUG_SET.size}`);
  for (const word of ["api", "health", "admin", "ADMIN", "Dashboard", "Login", "settings"]) {
    assert.strictEqual(isReservedSlug(word), true, `Expected '${word}' to be reserved`);
  }
  assert.strictEqual(isReservedSlug("stellar-deal-2026"), false, "Valid custom slug must be allowed");
  assert.strictEqual(isReservedSlug("summer_promo_99"), false, "Valid underscore slug must be allowed");

  const controller = new ShortLinkController();
  const validWallet = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

  for (const badSlug of ["api", "health", "admin", "ADMIN"]) {
    const req = {
      body: {
        slug: badSlug,
        targetUrl: "https://stormsale.io/deal",
        campaignId: "cmp-test-1",
        affiliateWallet: validWallet,
      },
    } as unknown as Request;
    const res = createMockRes();
    await controller.createShortLink(req, res as unknown as Response);
    assert.strictEqual(res.statusCode, 400, `Expected 400 for '${badSlug}', got ${res.statusCode}`);
    assert.ok(String((res.body as { error?: string })?.error || "").toLowerCase().includes("reserved"));
  }

  const okReq = {
    body: {
      slug: "stellar-deal-2026",
      targetUrl: "https://stormsale.io/deal",
      campaignId: "cmp-test-1",
      affiliateWallet: validWallet,
    },
  } as unknown as Request;
  const okRes = createMockRes();
  await controller.createShortLink(okReq, okRes as unknown as Response);
  assert.strictEqual(okRes.statusCode, 201, `Expected 201 for valid slug, got ${okRes.statusCode}`);

  console.log(`✔ Reserved slug validation tests passed (${RESERVED_SLUG_SET.size} reserved words, 14 assertions)`);
}

runTests().catch((err) => { console.error(err); process.exit(1); });
