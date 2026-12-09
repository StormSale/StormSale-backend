import { Request, Response } from 'express';
import { z } from 'zod';
import { WebhookService, validateCustomHeaders } from '../services/webhook.service';

const webhookService = new WebhookService();

const registerWebhookSchema = z.object({
  organizationId: z.string().min(1),
  name: z.string().min(2),
  url: z.string().url('Valid destination HTTPS endpoint URL is required'),
  events: z.array(z.string()).min(1, 'At least one subscribed event is required'),
  customHeaders: z.record(z.string(), z.string()).optional()
});

export class WebhookController {
  async registerWebhook(req: Request, res: Response) {
    try {
      const parsed = registerWebhookSchema.parse(req.body);
      if (parsed.customHeaders) {
        validateCustomHeaders(parsed.customHeaders);
      }
      const webhook = await webhookService.registerWebhook(parsed);
      res.status(201).json(webhook);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      if (
        error instanceof Error &&
        (error.message.includes('customHeaders') || error.message.includes('Header'))
      ) {
        res.status(400).json({ error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to register webhook';
      res.status(500).json({ error: message });
    }
  }

  async getOrganizationWebhooks(req: Request, res: Response) {
    try {
      const { orgId } = req.params;
      const webhooks = await webhookService.getOrganizationWebhooks(orgId as string);
      res.status(200).json(webhooks);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to list webhooks';
      res.status(500).json({ error: message });
    }
  }

  async sendTestPing(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const result = await webhookService.sendTestPing(id as string);
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof Error && error.message === 'Webhook endpoint not found') {
        res.status(404).json({ error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to send test ping';
      res.status(500).json({ error: message });
    }
  }
}
