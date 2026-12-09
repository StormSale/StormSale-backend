import crypto from 'crypto';
import { prisma } from '../config/prisma';
import {
  ExhaustedWebhookJob,
  WEBHOOK_FAILURE_ALERT_THRESHOLD,
  WebhookDeadLetterQueue
} from '../queues/webhook.queue';

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
}

export class WebhookService {
  private readonly dlq: WebhookDeadLetterQueue;

  constructor(dlq: WebhookDeadLetterQueue = new WebhookDeadLetterQueue()) {
    this.dlq = dlq;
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

  async handleExhaustedDelivery(job: ExhaustedWebhookJob) {
    const updated = await prisma.webhookEndpoint.update({
      where: { id: job.webhookId },
      data: { failureCount: { increment: 1 } }
    });

    const dlqResult = await this.dlq.enqueueExhaustedJob(job, updated.failureCount);
    return {
      webhookId: updated.id,
      failureCount: updated.failureCount,
      threshold: WEBHOOK_FAILURE_ALERT_THRESHOLD,
      ...dlqResult
    };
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
