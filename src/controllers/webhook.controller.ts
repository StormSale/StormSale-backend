import { Request, Response } from 'express';
import { WebhookReplayError, WebhookService } from '../services/webhook.service';
import { z } from 'zod';

const webhookService = new WebhookService();

const registerWebhookSchema = z.object({
  organizationId: z.string().min(1),
  name: z.string().min(2),
  url: z.string().url("Valid destination HTTPS endpoint URL is required"),
  events: z.array(z.string()).min(1, "At least one subscribed event is required")
});

const replayWebhookSchema = z.object({
  fromTimestamp: z.string().datetime({ offset: true }),
  toTimestamp: z.string().datetime({ offset: true }),
  eventTypes: z.array(z.string().min(1)).optional(),
  requesterWallet: z.string().min(1).optional(),
});

export class WebhookController {
  async registerWebhook(req: Request, res: Response) {
    try {
      const parsed = registerWebhookSchema.parse(req.body);
      const webhook = await webhookService.registerWebhook(parsed);
      res.status(201).json(webhook);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: (error as z.ZodError).issues });
        return;
      }
      res.status(500).json({ error: error.message });
    }
  }

  async getOrganizationWebhooks(req: Request, res: Response) {
    try {
      const { orgId } = req.params;
      const webhooks = await webhookService.getOrganizationWebhooks(orgId as string);
      res.status(200).json(webhooks);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }

  async sendTestPing(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const result = await webhookService.sendTestPing(id as string);
      res.status(200).json(result);
    } catch (error: any) {
      if (error.message === 'Webhook endpoint not found') {
        res.status(404).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: error.message });
    }
  }

  async replayMissedEvents(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const parsed = replayWebhookSchema.parse(req.body);
      const headerWallet =
        typeof req.headers['x-wallet-address'] === 'string'
          ? req.headers['x-wallet-address']
          : undefined;
      const requesterWallet = headerWallet || parsed.requesterWallet || '';

      const result = await webhookService.replayMissedEvents(id as string, {
        fromTimestamp: parsed.fromTimestamp,
        toTimestamp: parsed.toTimestamp,
        eventTypes: parsed.eventTypes,
        requesterWallet,
      });

      res.status(200).json(result);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: (error as z.ZodError).issues });
        return;
      }
      if (error instanceof WebhookReplayError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: error.message });
    }
  }
}
