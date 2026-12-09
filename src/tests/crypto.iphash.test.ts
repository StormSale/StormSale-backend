import assert from "assert";
import { hashClientIp, getDailySalt, normalizeClientIp } from "../utils/crypto";
import { ShortLinkService } from "../services/shortlink.service";
import { prisma } from "../config/prisma";

async function runTests() {
  const secret = "test-rotating-secret-key";
  const day1Morning = new Date("2026-12-09T01:15:00Z");
  const day1Evening = new Date("2026-12-09T23:45:00Z");
  const day2Morning = new Date("2026-12-10T00:05:00Z");

  const h1 = hashClientIp("203.0.113.42", { date: day1Morning, serverSecret: secret });
  const h2 = hashClientIp("203.0.113.42", { date: day1Evening, serverSecret: secret });
  assert.strictEqual(h1, h2, "Same IP on same UTC day must produce identical hash");
  assert.strictEqual(h1.length, 64, "HMAC-SHA256 hex digest must be 64 characters");
  assert.ok(!h1.includes("203.0.113.42"), "Hash must not contain raw IP");

  const hNextDay = hashClientIp("203.0.113.42", { date: day2Morning, serverSecret: secret });
  assert.notStrictEqual(h1, hNextDay, "Same IP on next UTC day must rotate");
  assert.notStrictEqual(getDailySalt(day1Morning, secret), getDailySalt(day2Morning, secret));

  assert.strictEqual(normalizeClientIp("198.51.100.7, 10.0.0.1"), "198.51.100.7");
  assert.strictEqual(normalizeClientIp("::ffff:198.51.100.7"), "198.51.100.7");
  assert.strictEqual(
    hashClientIp("198.51.100.7, 10.0.0.1", { date: day1Morning, serverSecret: secret }),
    hashClientIp("::ffff:198.51.100.7", { date: day1Morning, serverSecret: secret })
  );

  const service = new ShortLinkService();
  const wallet = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const created = await service.createShortLink({
    slug: "privacy-test-slug",
    targetUrl: "https://stormsale.io/privacy",
    campaignId: "cmp-privacy-1",
    affiliateWallet: wallet,
  });

  const rawIp = "192.0.2.88";
  await service.resolveShortLink(created.slug, rawIp, "sub-privacy");
  const clicks = await prisma.click.findMany({ where: { campaignId: "cmp-privacy-1" } });
  assert.strictEqual(clicks.length, 1);
  assert.notStrictEqual(clicks[0].ipHash, rawIp, "Raw IP must NEVER be stored");
  assert.strictEqual(clicks[0].ipHash, hashClientIp(rawIp));

  console.log("✔ Anonymized client IP hashing tests passed (9 assertions)");
}

runTests().catch((err) => { console.error(err); process.exit(1); });
