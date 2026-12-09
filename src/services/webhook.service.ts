import crypto from 'crypto';
import { prisma } from '../config/prisma';
import {
  DEFAULT_WEBHOOK_API_VERSION,
  WEBHOOK_VERSION_HEADER,
  buildVersionedWebhookDelivery,
  isSupportedWebhookApiVersion
} from '../serializers/webhook.serializer';

export interface RegisterWebhookInput {
  organizationId: string;
  name: string;
  url: string;
  events: string[];
  apiVersion?: string;
}

export class WebhookService {
  async registerWebhook(data: RegisterWebhookInput) {
    const apiVersion = data.apiVersion ?? DEFAULT_WEBHOOK_API_VERSION;
    if (!isSupportedWebhookApiVersion(apiVersion)) {
      throw new Error(`Unsupported webhook apiVersion: ${apiVersion}`);
    }

    const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');

    return prisma.webhookEndpoint.create({
      data: {
        organizationId: data.organizationId,
        name: data.name,
        url: data.url,
        secret,
        events: data.events.join(','),
        apiVersion,
        isActive: true
      } as Record<string, unknown> as never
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
      throw new Error('Webhook endpoint not found');
    }

    const endpointVersion =
      ((webhook as unknown as { apiVersion?: string }).apiVersion) ??
      DEFAULT_WEBHOOK_API_VERSION;

    const timestamp = Date.now();
    const delivery = buildVersionedWebhookDelivery(
      {
        id: `evt_${crypto.randomBytes(8).toString('hex')}`,
        event: 'ping.test',
        webhookId: webhook.id,
        organizationId: webhook.organizationId,
        timestampMs: timestamp,
        data: {
          message: 'StormSale webhook endpoint verification ping',
          activeEvents: webhook.events.split(',')
        }
      },
      endpointVersion
    );

    const signature = crypto
      .createHmac('sha256', webhook.secret)
      .update(JSON.stringify(delivery.payload))
      .digest('hex');

    await prisma.webhookEndpoint.update({
      where: { id: webhook.id },
      data: { totalDeliveries: { increment: 1 } }
    });

    return {
      status: 'delivered',
      endpointUrl: webhook.url,
      apiVersion: delivery.apiVersion,
      headers: {
        ...delivery.headers,
        [WEBHOOK_VERSION_HEADER]: delivery.apiVersion,
        'StormSale-Signature': `t=${timestamp},v1=${signature}`
      },
      signatureHeader: `t=${timestamp},v1=${signature}`,
      payload: delivery.payload
    };
  }
}
