import crypto from 'crypto';
import { prisma } from '../config/prisma';

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
}

export interface ReplayWebhookInput {
  fromTimestamp: string;
  toTimestamp: string;
  eventTypes?: string[];
  requesterWallet: string;
}

export interface ReplayedWebhookDelivery {
  eventId: string;
  eventType: string;
  occurredAt: string;
  status: 'enqueued';
  endpointUrl: string;
  signatureHeader: string;
  payload: Record<string, unknown>;
}

export interface ReplayWebhookResult {
  webhookId: string;
  organizationId: string;
  window: {
    fromTimestamp: string;
    toTimestamp: string;
  };
  replayedCount: number;
  deliveries: ReplayedWebhookDelivery[];
}

export const MAX_REPLAY_LOOKBACK_DAYS = 7;
export const MAX_REPLAY_LOOKBACK_MS = MAX_REPLAY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
const ALLOWED_REPLAY_ROLES = new Set(['ADMIN', 'MARKETING_MANAGER']);

export class WebhookReplayError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'WebhookReplayError';
    this.statusCode = statusCode;
  }
}

export function validateReplayWindow(
  fromTimestamp: string,
  toTimestamp: string,
  now: Date = new Date()
): { fromDate: Date; toDate: Date } {
  const fromDate = new Date(fromTimestamp);
  const toDate = new Date(toTimestamp);

  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw new WebhookReplayError('Invalid ISO timestamp for fromTimestamp or toTimestamp', 400);
  }

  if (fromDate.getTime() > toDate.getTime()) {
    throw new WebhookReplayError('fromTimestamp must be earlier than or equal to toTimestamp', 400);
  }

  const earliestAllowedMs = now.getTime() - MAX_REPLAY_LOOKBACK_MS;
  if (fromDate.getTime() < earliestAllowedMs) {
    throw new WebhookReplayError(
      `Replay window cannot exceed ${MAX_REPLAY_LOOKBACK_DAYS} days in the past`,
      400
    );
  }

  return { fromDate, toDate };
}

export class WebhookService {
  async registerWebhook(data: RegisterWebhookInput) {
    const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');

    return prisma.webhookEndpoint.create({
      data: {
        organizationId: data.organizationId,
        name: data.name,
        url: data.url,
        secret,
        events: data.events.join(','),
        isActive: true
      }
    });
  }

  async getOrganizationWebhooks(organizationId: string) {
    return prisma.webhookEndpoint.findMany({
      where: { organizationId }
    });
  }

  async sendTestPing(webhookId: string) {
    const webhook = await prisma.webhookEndpoint.findUnique({
      where: { id: webhookId }
    });

    if (!webhook) {
      throw new Error("Webhook endpoint not found");
    }

    const timestamp = Date.now();
    const payload = {
      event: "ping.test",
      webhookId: webhook.id,
      timestamp,
      data: {
        message: "StormSale webhook endpoint verification ping",
        organizationId: webhook.organizationId,
        activeEvents: webhook.events.split(',')
      }
    };

    const signature = crypto
      .createHmac('sha256', webhook.secret)
      .update(JSON.stringify(payload))
      .digest('hex');

    await prisma.webhookEndpoint.update({
      where: { id: webhook.id },
      data: { totalDeliveries: { increment: 1 } }
    });

    return {
      status: "delivered",
      endpointUrl: webhook.url,
      signatureHeader: `t=${timestamp},v1=${signature}`,
      payload
    };
  }

  async replayMissedEvents(
    webhookId: string,
    input: ReplayWebhookInput,
    now: Date = new Date()
  ): Promise<ReplayWebhookResult> {
    if (!input.requesterWallet || input.requesterWallet.trim().length === 0) {
      throw new WebhookReplayError('Requester wallet address is required', 401);
    }

    const { fromDate, toDate } = validateReplayWindow(
      input.fromTimestamp,
      input.toTimestamp,
      now
    );

    const webhook = await prisma.webhookEndpoint.findUnique({
      where: { id: webhookId },
      include: { organization: true },
    });

    if (!webhook) {
      throw new WebhookReplayError('Webhook endpoint not found', 404);
    }

    const normalizedWallet = input.requesterWallet.trim().toLowerCase();
    const isOwner =
      webhook.organization &&
      webhook.organization.ownerAddress.toLowerCase() === normalizedWallet;

    if (!isOwner) {
      const members = await prisma.teamMember.findMany({
        where: { organizationId: webhook.organizationId },
      });
      const member = members.find(
        (m) => m.walletAddress.toLowerCase() === normalizedWallet
      );
      if (!member || !ALLOWED_REPLAY_ROLES.has(member.role)) {
        throw new WebhookReplayError(
          'Forbidden: ADMIN or MARKETING_MANAGER role is required to replay webhooks',
          403
        );
      }
    }

    const subscribedEvents = new Set(
      webhook.events
        .split(',')
        .map((e) => e.trim())
        .filter((e) => e.length > 0)
    );

    const requestedTypes =
      input.eventTypes && input.eventTypes.length > 0
        ? new Set(input.eventTypes.map((e) => e.trim()).filter((e) => e.length > 0))
        : null;

    const shouldInclude = (eventType: string): boolean => {
      const subscribed = subscribedEvents.has('*') || subscribedEvents.has(eventType);
      if (!subscribed) return false;
      if (requestedTypes && !requestedTypes.has(eventType)) return false;
      return true;
    };

    const historicalEvents: Array<{
      eventId: string;
      eventType: string;
      occurredAt: Date;
      data: Record<string, unknown>;
    }> = [];

    if (shouldInclude('campaign.created')) {
      const campaigns = await prisma.campaign.findMany({
        where: {
          organizationId: webhook.organizationId,
          createdAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { createdAt: 'asc' },
      });
      for (const c of campaigns) {
        historicalEvents.push({
          eventId: `campaign:${c.id}`,
          eventType: 'campaign.created',
          occurredAt: c.createdAt,
          data: {
            campaignId: c.id,
            onChainId: c.onChainId,
            title: c.title,
            budget: c.budget,
            currency: c.currency,
          },
        });
      }
    }

    if (shouldInclude('click.recorded')) {
      const clicks = await prisma.click.findMany({
        where: {
          campaign: { organizationId: webhook.organizationId },
          createdAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { createdAt: 'asc' },
      });
      for (const click of clicks) {
        historicalEvents.push({
          eventId: `click:${click.id}`,
          eventType: 'click.recorded',
          occurredAt: click.createdAt,
          data: {
            clickId: click.id,
            campaignId: click.campaignId,
            affiliateWallet: click.affiliateWallet,
            subId: click.subId,
          },
        });
      }
    }

    if (shouldInclude('fraud.detected')) {
      const fraudRecords = await prisma.fraudRecord.findMany({
        where: {
          campaign: { organizationId: webhook.organizationId },
          createdAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { createdAt: 'asc' },
      });
      for (const rec of fraudRecords) {
        historicalEvents.push({
          eventId: `fraud:${rec.id}`,
          eventType: 'fraud.detected',
          occurredAt: rec.createdAt,
          data: {
            fraudRecordId: rec.id,
            campaignId: rec.campaignId,
            affiliateAddress: rec.affiliateAddress,
            riskLevel: rec.riskLevel,
            isAnomaly: rec.isAnomaly,
            reason: rec.reason,
          },
        });
      }
    }

    // Strict chronological order across all event types
    historicalEvents.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

    const deliveries: ReplayedWebhookDelivery[] = historicalEvents.map((ev) => {
      const replayTimestamp = now.getTime();
      const payload: Record<string, unknown> = {
        event: ev.eventType,
        eventId: ev.eventId,
        webhookId: webhook.id,
        organizationId: webhook.organizationId,
        replayed: true,
        occurredAt: ev.occurredAt.toISOString(),
        timestamp: replayTimestamp,
        data: ev.data,
      };
      const signature = crypto
        .createHmac('sha256', webhook.secret)
        .update(JSON.stringify(payload))
        .digest('hex');

      return {
        eventId: ev.eventId,
        eventType: ev.eventType,
        occurredAt: ev.occurredAt.toISOString(),
        status: 'enqueued',
        endpointUrl: webhook.url,
        signatureHeader: `t=${replayTimestamp},v1=${signature}`,
        payload,
      };
    });

    if (deliveries.length > 0) {
      await prisma.webhookEndpoint.update({
        where: { id: webhook.id },
        data: { totalDeliveries: { increment: deliveries.length } },
      });
    }

    return {
      webhookId: webhook.id,
      organizationId: webhook.organizationId,
      window: {
        fromTimestamp: fromDate.toISOString(),
        toTimestamp: toDate.toISOString(),
      },
      replayedCount: deliveries.length,
      deliveries,
    };
  }
}
