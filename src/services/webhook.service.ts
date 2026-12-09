import crypto from 'crypto';
import { AudienceType } from '@prisma/client';
import { prisma } from '../config/prisma';

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
  filterCampaignIds?: string[];
  filterAudience?: AudienceType;
}

export interface WebhookFilterableEndpoint {
  id: string;
  events: string;
  isActive: boolean;
  filterCampaignIds?: string | null;
  filterAudience?: AudienceType | null;
}

export interface WebhookDispatchEvent {
  eventType: string;
  campaignId?: string;
  audience?: AudienceType;
}

export interface FilterEvaluationResult {
  deliver: boolean;
  reason?: string;
}

export function parseFilterCampaignIds(raw?: string | null): string[] {
  if (!raw || !raw.trim()) {
    return [];
  }
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
}

export function shouldDeliverWebhookEvent(
  endpoint: WebhookFilterableEndpoint,
  event: WebhookDispatchEvent
): FilterEvaluationResult {
  if (!endpoint.isActive) {
    return { deliver: false, reason: 'Endpoint is inactive' };
  }

  const subscribedEvents = endpoint.events
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);

  if (!subscribedEvents.includes('*') && !subscribedEvents.includes(event.eventType)) {
    return { deliver: false, reason: `Event type ${event.eventType} is not subscribed` };
  }

  if (endpoint.filterAudience) {
    if (!event.audience || event.audience !== endpoint.filterAudience) {
      return {
        deliver: false,
        reason: `Audience mismatch: expected ${endpoint.filterAudience}`
      };
    }
  }

  const allowedCampaignIds = parseFilterCampaignIds(endpoint.filterCampaignIds);
  if (allowedCampaignIds.length > 0) {
    if (!event.campaignId || !allowedCampaignIds.includes(event.campaignId)) {
      return {
        deliver: false,
        reason: `Campaign ${event.campaignId ?? 'none'} does not match filterCampaignIds`
      };
    }
  }

  return { deliver: true };
}

export function filterMatchingEndpoints<T extends WebhookFilterableEndpoint>(
  endpoints: T[],
  event: WebhookDispatchEvent
): { matched: T[]; skipped: Array<{ endpointId: string; reason: string }> } {
  const matched: T[] = [];
  const skipped: Array<{ endpointId: string; reason: string }> = [];

  for (const endpoint of endpoints) {
    const decision = shouldDeliverWebhookEvent(endpoint, event);
    if (decision.deliver) {
      matched.push(endpoint);
    } else {
      skipped.push({
        endpointId: endpoint.id,
        reason: decision.reason ?? 'Filtered out'
      });
    }
  }

  return { matched, skipped };
}

export class WebhookService {
  async registerWebhook(data: RegisterWebhookInput) {
    const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');
    const filterCampaignIds =
      data.filterCampaignIds && data.filterCampaignIds.length > 0
        ? data.filterCampaignIds.map((id) => id.trim()).filter(Boolean).join(',')
        : null;

    return prisma.webhookEndpoint.create({
      data: {
        organizationId: data.organizationId,
        name: data.name,
        url: data.url,
        secret,
        events: data.events.join(','),
        filterCampaignIds,
        filterAudience: data.filterAudience ?? null,
        isActive: true
      } as Record<string, unknown> as never
    });
  }

  async getOrganizationWebhooks(organizationId: string) {
    return prisma.webhookEndpoint.findMany({
      where: { organizationId }
    });
  }

  async resolveEndpointsForEvent(organizationId: string, event: WebhookDispatchEvent) {
    const endpoints = (await prisma.webhookEndpoint.findMany({
      where: { organizationId }
    })) as unknown as WebhookFilterableEndpoint[];

    return filterMatchingEndpoints(endpoints, event);
  }

  async sendTestPing(webhookId: string) {
    const webhook = await prisma.webhookEndpoint.findUnique({
      where: { id: webhookId }
    });

    if (!webhook) {
      throw new Error('Webhook endpoint not found');
    }

    const timestamp = Date.now();
    const payload = {
      event: 'ping.test',
      webhookId: webhook.id,
      timestamp,
      data: {
        message: 'StormSale webhook endpoint verification ping',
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
      status: 'delivered',
      endpointUrl: webhook.url,
      signatureHeader: `t=${timestamp},v1=${signature}`,
      payload
    };
  }
}
