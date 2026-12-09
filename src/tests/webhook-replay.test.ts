import assert from 'assert';
import { prisma } from '../config/prisma';
import {
  WebhookReplayError,
  WebhookService,
  validateReplayWindow,
} from '../services/webhook.service';

async function runTests() {
  const now = new Date('2026-12-09T12:00:00.000Z');

  // 1. Replay window validation (max 7 days in the past)
  const valid = validateReplayWindow(
    '2026-12-05T00:00:00.000Z',
    '2026-12-09T11:00:00.000Z',
    now
  );
  assert.strictEqual(valid.fromDate.toISOString(), '2026-12-05T00:00:00.000Z');

  assert.throws(
    () =>
      validateReplayWindow(
        '2026-12-01T00:00:00.000Z', // > 7 days ago
        '2026-12-09T00:00:00.000Z',
        now
      ),
    (err: unknown) => err instanceof WebhookReplayError && err.statusCode === 400
  );

  assert.throws(
    () =>
      validateReplayWindow(
        '2026-12-09T10:00:00.000Z',
        '2026-12-08T10:00:00.000Z', // from > to
        now
      ),
    (err: unknown) => err instanceof WebhookReplayError && err.statusCode === 400
  );

  // 2. Mocked Prisma tests for RBAC, chronological ordering, and eventTypes filter
  const origWebhookFind = prisma.webhookEndpoint.findUnique;
  const origWebhookUpdate = prisma.webhookEndpoint.update;
  const origTeamFind = prisma.teamMember.findMany;
  const origCampaignFind = prisma.campaign.findMany;
  const origClickFind = prisma.click.findMany;
  const origFraudFind = prisma.fraudRecord.findMany;

  let incrementedBy = 0;

  (prisma.webhookEndpoint as any).findUnique = async () => ({
    id: 'wh-1',
    organizationId: 'org-1',
    name: 'ERP Hook',
    url: 'https://partner.example.com/webhooks',
    secret: 'whsec_testsecret',
    events: 'campaign.created,click.recorded,fraud.detected',
    isActive: true,
    organization: {
      id: 'org-1',
      ownerAddress: 'GOWNER00000000000000000000000000000000000000000000000000',
    },
  });

  (prisma.webhookEndpoint as any).update = async (args: any) => {
    incrementedBy += args.data.totalDeliveries.increment;
    return {};
  };

  (prisma.teamMember as any).findMany = async () => [
    { walletAddress: 'GADMIN111', role: 'ADMIN' },
    { walletAddress: 'GMKTG222', role: 'MARKETING_MANAGER' },
    { walletAddress: 'GVIEWER333', role: 'VIEWER' },
  ];

  (prisma.campaign as any).findMany = async () => [
    {
      id: 'c-1',
      onChainId: 'onchain-1',
      title: 'Q4 Launch',
      budget: 5000,
      currency: 'XLM',
      createdAt: new Date('2026-12-08T10:00:00.000Z'),
    },
  ];

  (prisma.click as any).findMany = async () => [
    {
      id: 'clk-1',
      campaignId: 'c-1',
      affiliateWallet: 'GAFF1',
      subId: 'newsletter',
      createdAt: new Date('2026-12-08T09:00:00.000Z'),
    },
  ];

  (prisma.fraudRecord as any).findMany = async () => [
    {
      id: 'fr-1',
      campaignId: 'c-1',
      affiliateAddress: 'GAFF2',
      riskLevel: 'HIGH',
      isAnomaly: true,
      reason: 'velocity_spike',
      createdAt: new Date('2026-12-08T11:30:00.000Z'),
    },
  ];

  try {
    const svc = new WebhookService();

    // Missing wallet -> 401
    await assert.rejects(
      () =>
        svc.replayMissedEvents(
          'wh-1',
          {
            fromTimestamp: '2026-12-08T00:00:00.000Z',
            toTimestamp: '2026-12-09T00:00:00.000Z',
            requesterWallet: '',
          },
          now
        ),
      (err: unknown) => err instanceof WebhookReplayError && err.statusCode === 401
    );

    // VIEWER role -> 403
    await assert.rejects(
      () =>
        svc.replayMissedEvents(
          'wh-1',
          {
            fromTimestamp: '2026-12-08T00:00:00.000Z',
            toTimestamp: '2026-12-09T00:00:00.000Z',
            requesterWallet: 'GVIEWER333',
          },
          now
        ),
      (err: unknown) => err instanceof WebhookReplayError && err.statusCode === 403
    );

    // MARKETING_MANAGER -> allowed, chronological order: click (09:00), campaign (10:00), fraud (11:30)
    const res = await svc.replayMissedEvents(
      'wh-1',
      {
        fromTimestamp: '2026-12-08T00:00:00.000Z',
        toTimestamp: '2026-12-09T00:00:00.000Z',
        requesterWallet: 'GMKTG222',
      },
      now
    );

    assert.strictEqual(res.replayedCount, 3);
    assert.deepStrictEqual(
      res.deliveries.map((d) => d.eventType),
      ['click.recorded', 'campaign.created', 'fraud.detected']
    );
    assert.ok(res.deliveries[0].signatureHeader.startsWith(`t=${now.getTime()},v1=`));
    assert.strictEqual(incrementedBy, 3);

    // eventTypes filter
    const filtered = await svc.replayMissedEvents(
      'wh-1',
      {
        fromTimestamp: '2026-12-08T00:00:00.000Z',
        toTimestamp: '2026-12-09T00:00:00.000Z',
        eventTypes: ['fraud.detected'],
        requesterWallet: 'GADMIN111',
      },
      now
    );
    assert.strictEqual(filtered.replayedCount, 1);
    assert.strictEqual(filtered.deliveries[0].eventType, 'fraud.detected');
  } finally {
    (prisma.webhookEndpoint as any).findUnique = origWebhookFind;
    (prisma.webhookEndpoint as any).update = origWebhookUpdate;
    (prisma.teamMember as any).findMany = origTeamFind;
    (prisma.campaign as any).findMany = origCampaignFind;
    (prisma.click as any).findMany = origClickFind;
    (prisma.fraudRecord as any).findMany = origFraudFind;
  }

  console.log('ALL webhook replay tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
