import crypto from 'crypto';
import { prisma } from '../config/prisma';

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
}

export type WebhookDeliveryStatus = 'delivered' | 'failed' | 'queued';

export interface WebhookDeliveryRecord {
  organizationId: string;
  webhookId: string;
  status: WebhookDeliveryStatus;
  latencyMs: number;
  timestampMs: number;
}

export interface WindowWebhookMetrics {
  totalDeliveries: number;
  deliveredCount: number;
  failedCount: number;
  successRatePercent: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
}

export interface OrganizationWebhookMetrics extends WindowWebhookMetrics {
  organizationId: string;
  activeEndpointsCount: number;
  queueDepth: number;
  windows: {
    '24h': WindowWebhookMetrics;
    '7d': WindowWebhookMetrics;
    '30d': WindowWebhookMetrics;
  };
}

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

const deliveryLog: WebhookDeliveryRecord[] = [];

export function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clamped = Math.max(0, Math.min(sortedValues.length - 1, idx));
  return Number(sortedValues[clamped].toFixed(2));
}

function summarizeRecords(records: WebhookDeliveryRecord[]): WindowWebhookMetrics {
  const completed = records.filter((r) => r.status === 'delivered' || r.status === 'failed');
  const deliveredCount = completed.filter((r) => r.status === 'delivered').length;
  const failedCount = completed.length - deliveredCount;
  const totalDeliveries = completed.length;
  const successRatePercent =
    totalDeliveries === 0 ? 100 : Number(((deliveredCount / totalDeliveries) * 100).toFixed(2));

  const latencies = completed.map((r) => r.latencyMs).sort((a, b) => a - b);
  const avgLatencyMs =
    latencies.length === 0
      ? 0
      : Number((latencies.reduce((acc, v) => acc + v, 0) / latencies.length).toFixed(2));
  const p95LatencyMs = computePercentile(latencies, 95);

  return {
    totalDeliveries,
    deliveredCount,
    failedCount,
    successRatePercent,
    avgLatencyMs,
    p95LatencyMs,
  };
}

export class WebhookService {
  recordDelivery(record: WebhookDeliveryRecord): void {
    deliveryLog.push(record);
  }

  clearDeliveryLog(organizationId?: string): void {
    if (!organizationId) {
      deliveryLog.length = 0;
      return;
    }
    for (let i = deliveryLog.length - 1; i >= 0; i--) {
      if (deliveryLog[i].organizationId === organizationId) {
        deliveryLog.splice(i, 1);
      }
    }
  }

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

  async getOrganizationWebhookMetrics(
    organizationId: string,
    nowMs: number = Date.now()
  ): Promise<OrganizationWebhookMetrics> {
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: { organizationId }
    });
    const activeEndpointsCount = endpoints.filter((e: { isActive?: boolean }) => e.isActive !== false).length;

    const orgRecords = deliveryLog.filter((r) => r.organizationId === organizationId);
    const queueDepth = orgRecords.filter((r) => r.status === 'queued').length;

    const cutoff24h = nowMs - MS_PER_DAY;
    const cutoff7d = nowMs - 7 * MS_PER_DAY;
    const cutoff30d = nowMs - 30 * MS_PER_DAY;

    const records24h = orgRecords.filter((r) => r.timestampMs >= cutoff24h);
    const records7d = orgRecords.filter((r) => r.timestampMs >= cutoff7d);
    const records30d = orgRecords.filter((r) => r.timestampMs >= cutoff30d);

    const overall = summarizeRecords(orgRecords);

    return {
      organizationId,
      activeEndpointsCount,
      queueDepth,
      ...overall,
      windows: {
        '24h': summarizeRecords(records24h),
        '7d': summarizeRecords(records7d),
        '30d': summarizeRecords(records30d),
      },
    };
  }

  async sendTestPing(webhookId: string) {
    const startedAt = Date.now();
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

    this.recordDelivery({
      organizationId: webhook.organizationId,
      webhookId: webhook.id,
      status: 'delivered',
      latencyMs: Math.max(1, Date.now() - startedAt),
      timestampMs: timestamp,
    });

    return {
      status: "delivered",
      endpointUrl: webhook.url,
      signatureHeader: `t=${timestamp},v1=${signature}`,
      payload
    };
  }
}
