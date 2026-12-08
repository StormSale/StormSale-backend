process.env.NODE_ENV = 'test';

import assert from 'assert';
import { prisma } from '../config/prisma';
import { FraudService } from '../services/fraud.service';
import { WebhookService } from '../services/webhook.service';

const WALLET = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

async function run() {
  const fraudService = new FraudService();
  const webhookService = new WebhookService();

  // Seed organization, campaign, and two webhooks (one subscribed, one unrelated)
  const org = await prisma.organization.create({
    data: { name: 'Alert Test Org', ownerAddress: WALLET },
  });
  const user = await prisma.user.create({
    data: { walletAddress: WALLET, role: 'ADVERTISER' },
  });
  const campaign = await prisma.campaign.create({
    data: {
      title: 'Fraud Alert Campaign',
      description: 'Test campaign for fraud telemetry alerts',
      tags: 'test',
      advertiserId: user.id,
      organizationId: org.id,
    },
  });
  const whFraud = await webhookService.registerWebhook({
    organizationId: org.id,
    name: 'Fraud Alert Hook',
    url: 'https://hooks.example.com/fraud',
    events: ['fraud.anomaly_detected'],
  });
  const whOther = await webhookService.registerWebhook({
    organizationId: org.id,
    name: 'Other Hook',
    url: 'https://hooks.example.com/other',
    events: ['campaign.created'],
  });

  const t0 = new Date('2026-12-08T12:00:00.000Z');

  // 1. LOW risk must NOT dispatch webhook
  const low = await fraudService.evaluateRisk({
    campaignId: campaign.id,
    affiliateAddress: WALLET,
    clickTimestamp: t0.toISOString(),
    conversionTimestamp: new Date(t0.getTime() + 10_000).toISOString(),
    ipHash: 'lowhash1111',
    velocityPerMinute: 1,
    campaignMeanVelocity: 2,
    campaignStdDev: 1,
  });
  assert.strictEqual(low.riskLevel, 'LOW');
  assert.strictEqual(low.webhookAlertsDispatched, 0);
  console.log('  ✓ LOW risk does not dispatch fraud.anomaly_detected webhook');

  // 2. MEDIUM risk must NOT dispatch webhook
  const med = await fraudService.evaluateRisk({
    campaignId: campaign.id,
    affiliateAddress: WALLET,
    clickTimestamp: t0.toISOString(),
    conversionTimestamp: new Date(t0.getTime() + 10_000).toISOString(),
    ipHash: 'medhash2222',
    velocityPerMinute: 4.2,
    campaignMeanVelocity: 2,
    campaignStdDev: 1,
  });
  assert.strictEqual(med.riskLevel, 'MEDIUM');
  assert.strictEqual(med.webhookAlertsDispatched, 0);
  console.log('  ✓ MEDIUM risk does not dispatch fraud.anomaly_detected webhook');

  // 3. HIGH risk MUST dispatch fraud.anomaly_detected to subscribed endpoint only
  const high = await fraudService.evaluateRisk({
    campaignId: campaign.id,
    affiliateAddress: WALLET,
    clickTimestamp: t0.toISOString(),
    conversionTimestamp: new Date(t0.getTime() + 500).toISOString(),
    ipHash: 'highhash3333',
    velocityPerMinute: 1,
    campaignMeanVelocity: 2,
    campaignStdDev: 1,
  });
  assert.strictEqual(high.riskLevel, 'HIGH');
  assert.strictEqual(high.webhookAlertsDispatched, 1);
  assert.strictEqual(high.webhookAlerts[0].event, 'fraud.anomaly_detected');
  assert.strictEqual(high.webhookAlerts[0].webhookId, whFraud.id);
  assert(high.webhookAlerts[0].signatureHeader.startsWith('t='));
  assert.strictEqual(high.webhookAlerts[0].payload.data.campaignId, campaign.id);
  assert.strictEqual(high.webhookAlerts[0].payload.data.timeDeltaSeconds, 0.5);
  console.log('  ✓ HIGH risk dispatches signed fraud.anomaly_detected alert with full payload');

  // 4. CRITICAL risk MUST dispatch webhook and increment totalDeliveries
  const crit = await fraudService.evaluateRisk({
    campaignId: campaign.id,
    affiliateAddress: WALLET,
    clickTimestamp: t0.toISOString(),
    conversionTimestamp: new Date(t0.getTime() + 300).toISOString(),
    ipHash: 'crithash4444',
    velocityPerMinute: 10,
    campaignMeanVelocity: 2,
    campaignStdDev: 1,
  });
  assert.strictEqual(crit.riskLevel, 'CRITICAL');
  assert.strictEqual(crit.webhookAlertsDispatched, 1);
  assert.strictEqual(crit.webhookAlerts[0].payload.data.riskLevel, 'CRITICAL');
  assert(crit.webhookAlerts[0].payload.data.zScore >= 3.0);

  const updatedFraudHook = await prisma.webhookEndpoint.findUnique({ where: { id: whFraud.id } });
  const updatedOtherHook = await prisma.webhookEndpoint.findUnique({ where: { id: whOther.id } });
  assert.strictEqual(updatedFraudHook?.totalDeliveries, 2);
  assert.strictEqual(updatedOtherHook?.totalDeliveries, 0);
  console.log('  ✓ CRITICAL risk dispatches alert and increments delivery counter (2 vs 0)');
}

run()
  .then(() => {
    console.log('✔ Fraud webhook dispatch tests PASSED (4/4)');
    process.exit(0);
  })
  .catch((err) => {
    console.error('✗ Fraud webhook dispatch tests FAILED:', err);
    process.exit(1);
  });
