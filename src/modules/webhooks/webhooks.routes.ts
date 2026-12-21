import crypto from 'crypto';
import type { Request } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors';
import { httpUrlSchema, param } from '../../core/http';
import { currentAddress, requireAuth } from '../../core/middleware/auth';
import { requireOrgRole } from '../organizations/organizations.routes';
import { assertAllowedScheme, UnsafeWebhookTargetError } from './url-guard';
import { serializeWebhook, WebhookDeliveryService } from './webhooks.service';

const eventName = z.string().trim().min(1).max(64).regex(/^[a-z0-9_.*-]+$/i, 'Invalid event name');

/** Matches StormSale/src/lib/api.ts registerWebhook (only a hash of the secret leaves the browser). */
const registerSchema = z.object({
  id: z.string().optional(), // client-side id; ignored
  name: z.string().trim().min(2).max(120),
  url: httpUrlSchema,
  secretHash: z.string().trim().regex(/^[0-9a-f]{64}$/i, 'secretHash must be a SHA-256 hex digest').optional(),
  events: z.array(eventName).min(1).max(50),
  isActive: z.boolean().optional(),
  description: z.string().trim().max(500).optional(),
  organizationId: z.string().uuid().optional(),
});

const updateSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    url: httpUrlSchema.optional(),
    events: z.array(eventName).min(1).max(50).optional(),
    isActive: z.boolean().optional(),
    description: z.string().trim().max(500).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update' });

const dispatchSchema = z.object({
  event: eventName,
  payload: z.record(z.string(), z.unknown()).default({}),
  deliveryId: z.string().trim().max(100).optional(),
});

const uuid = z.string().uuid();

export function webhookRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db, config } = ctx;
  const delivery = new WebhookDeliveryService(ctx);
  router.use(requireAuth);

  const checkScheme = (url: string) => {
    try {
      assertAllowedScheme(url, config.webhooks.allowPrivateTargets);
    } catch (err) {
      if (err instanceof UnsafeWebhookTargetError) throw badRequest(err.message);
      throw err;
    }
  };

  /** Loads a webhook the caller may manage: its owner, an org ADMIN, or a platform admin. */
  async function loadManageable(req: Request) {
    const id = param(uuid, req.params.id, 'id');
    const webhook = await db.webhookEndpoint.findUnique({ where: { id } });
    if (!webhook) throw notFound('Webhook endpoint not found');
    const caller = currentAddress(req);
    if (req.auth!.isAdmin || webhook.ownerAddress === caller) return webhook;
    if (webhook.organizationId) {
      await requireOrgRole(db, webhook.organizationId, caller, false, ['ADMIN']);
      return webhook;
    }
    throw forbidden('You cannot manage this webhook');
  }

  router.post('/', async (req, res) => {
    const caller = currentAddress(req);
    const input = registerSchema.parse(req.body);
    checkScheme(input.url);
    if (input.organizationId) {
      await requireOrgRole(db, input.organizationId, caller, req.auth!.isAdmin, ['ADMIN']);
    }
    // Without a client-provided secret hash, generate a secret and return it exactly once.
    const generatedSecret = input.secretHash ? null : `whsec_${crypto.randomBytes(24).toString('hex')}`;
    const webhook = await db.webhookEndpoint.create({
      data: {
        organizationId: input.organizationId ?? null,
        ownerAddress: caller,
        name: input.name,
        description: input.description ?? null,
        url: input.url,
        secret: generatedSecret ?? input.secretHash!.toLowerCase(),
        events: input.events.join(','),
        isActive: input.isActive ?? true,
      },
    });
    res.status(201).json({ ...serializeWebhook(webhook), ...(generatedSecret ? { secret: generatedSecret } : {}) });
  });

  router.get('/mine', async (req, res) => {
    const rows = await db.webhookEndpoint.findMany({
      where: { ownerAddress: currentAddress(req) },
      orderBy: { createdAt: 'desc' },
    });
    res.json(rows.map(serializeWebhook));
  });

  router.get('/organization/:orgId', async (req, res) => {
    const orgId = param(uuid, req.params.orgId, 'orgId');
    await requireOrgRole(db, orgId, currentAddress(req), req.auth!.isAdmin);
    const rows = await db.webhookEndpoint.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' } });
    res.json(rows.map(serializeWebhook));
  });

  router.patch('/:id', async (req, res) => {
    const webhook = await loadManageable(req);
    const input = updateSchema.parse(req.body);
    if (input.url) checkScheme(input.url);
    const updated = await db.webhookEndpoint.update({
      where: { id: webhook.id },
      data: {
        ...input,
        events: input.events ? input.events.join(',') : undefined,
        // Re-enabling resets the failure streak.
        ...(input.isActive === true ? { failureCount: 0 } : {}),
      },
    });
    res.json(serializeWebhook(updated));
  });

  router.delete('/:id', async (req, res) => {
    const webhook = await loadManageable(req);
    await db.webhookEndpoint.delete({ where: { id: webhook.id } });
    res.json({ success: true, id: webhook.id });
  });

  router.get('/:id/deliveries', async (req, res) => {
    const webhook = await loadManageable(req);
    res.json(
      await db.webhookDelivery.findMany({ where: { webhookId: webhook.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    );
  });

  const sendTest = async (req: Request) => {
    const webhook = await loadManageable(req);
    return delivery.deliver(webhook, {
      event: 'ping.test',
      isTest: true,
      payload: {
        message: 'StormSale webhook endpoint verification ping',
        organizationId: webhook.organizationId,
        activeEvents: webhook.events.split(','),
      },
    });
  };
  router.post('/:id/test', async (req, res) => {
    res.json(await sendTest(req));
  });
  router.post('/:id/test-ping', async (req, res) => {
    res.json(await sendTest(req)); // legacy alias
  });

  router.post('/:id/dispatch', async (req, res) => {
    const webhook = await loadManageable(req);
    const input = dispatchSchema.parse(req.body);
    if (!webhook.isActive) throw conflict('Webhook endpoint is paused');
    const subscribed = webhook.events.split(',');
    if (!subscribed.includes(input.event) && !subscribed.includes('*')) {
      throw badRequest(`Endpoint is not subscribed to "${input.event}"`);
    }
    res.json(await delivery.deliver(webhook, { ...input, isTest: false }));
  });

  return router;
}
