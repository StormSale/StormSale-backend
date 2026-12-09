import assert from "assert";
import {
  FraudService,
  fraudEventBus,
  AFFILIATE_FRAUD_PAUSED_EVENT,
  type AffiliateFraudPausedPayload,
} from "../services/fraud.service";
import { ShortLinkService } from "../services/shortlink.service";

async function runTests() {
  const fraudService = new FraudService();
  const shortLinkService = new ShortLinkService();

  const affiliate = "GPAUSEAFF1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const baseMs = Date.now();
  const emittedEvents: AffiliateFraudPausedPayload[] = [];
  const listener = (payload: AffiliateFraudPausedPayload) => emittedEvents.push(payload);
  fraudEventBus.on(AFFILIATE_FRAUD_PAUSED_EVENT, listener);

  try {
    // Create a short link for this affiliate
    await shortLinkService.createShortLink({
      slug: "pause-policy-link",
      targetUrl: "https://merchant.example/promo",
      campaignId: "cmp-pause-78",
      affiliateWallet: affiliate,
    });

    // 1st CRITICAL evaluation within 24h -> NOT paused yet, no webhook emitted
    const first = await fraudService.evaluateRisk({
      campaignId: "cmp-pause-78",
      affiliateAddress: affiliate,
      clickTimestamp: new Date(baseMs).toISOString(),
      conversionTimestamp: new Date(baseMs + 500).toISOString(),
      ipHash: "hash-p1",
      velocityPerMinute: 25,
      campaignMeanVelocity: 2,
      campaignStdDev: 1,
    });
    assert.strictEqual(first.riskLevel, "CRITICAL");
    assert.strictEqual(first.isPaused, false, "First CRITICAL evaluation must not auto-pause");
    assert.strictEqual(first.criticalCount24h, 1);
    assert.strictEqual(emittedEvents.length, 0);

    // 2nd CRITICAL evaluation within 24h -> AUTO-PAUSED + emits affiliate.fraud_paused
    const second = await fraudService.evaluateRisk({
      campaignId: "cmp-pause-78",
      affiliateAddress: affiliate,
      clickTimestamp: new Date(baseMs + 5000).toISOString(),
      conversionTimestamp: new Date(baseMs + 5400).toISOString(),
      ipHash: "hash-p2",
      velocityPerMinute: 30,
      campaignMeanVelocity: 2,
      campaignStdDev: 1,
    });
    assert.strictEqual(second.riskLevel, "CRITICAL");
    assert.strictEqual(second.isPaused, true, "Second CRITICAL evaluation in 24h must auto-pause affiliate");
    assert.strictEqual(second.criticalCount24h, 2);
    assert.strictEqual(second.emittedEvent, AFFILIATE_FRAUD_PAUSED_EVENT);
    assert.strictEqual(emittedEvents.length, 1);
    assert.strictEqual(emittedEvents[0].affiliateAddress, affiliate.toLowerCase());

    // Affiliate short link now redirects to pause notice
    const resolved = await shortLinkService.resolveShortLink("pause-policy-link", "198.51.100.2");
    assert.ok(resolved, "Resolved link should exist");
    assert.strictEqual((resolved as { isPaused?: boolean }).isPaused, true);
    assert.ok(resolved.targetUrl.startsWith("/paused?"), "Paused link must redirect to pause notice");
  } finally {
    fraudEventBus.off(AFFILIATE_FRAUD_PAUSED_EVENT, listener);
  }

  console.log("✔ Automated affiliate pause policy tests passed (12 assertions)");
}

runTests().catch((err) => { console.error(err); process.exit(1); });
