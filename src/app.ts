import express, { Router } from 'express';
import type { AppContext } from './core/context';
import { authenticate } from './core/middleware/auth';
import { errorHandler, notFoundHandler } from './core/middleware/error-handler';
import { corsMiddleware, rateLimits, securityHeaders } from './core/middleware/security';
import { adminRoutes } from './modules/admin/admin.routes';
import { authRoutes } from './modules/auth/auth.routes';
import { campaignRoutes } from './modules/campaigns/campaigns.routes';
import { fraudRoutes } from './modules/fraud/fraud.routes';
import { healthHandler } from './modules/health/health.routes';
import { organizationRoutes } from './modules/organizations/organizations.routes';
import { paymentRoutes, polarWebhookHandler } from './modules/payments/payments.routes';
import { rampRoutes } from './modules/ramps/ramps.routes';
import { referralRoutes } from './modules/referrals/referrals.routes';
import { shortLinkRoutes } from './modules/shortlinks/shortlinks.routes';
import { userRoutes } from './modules/users/users.routes';
import { webhookRoutes } from './modules/webhooks/webhooks.routes';

export function createApp(ctx: AppContext) {
  const app = express();
  const limits = rateLimits(ctx.config);

  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy);

  app.use(securityHeaders());
  app.use(corsMiddleware(ctx.config));
  // Signed provider webhooks need the exact bytes, so they bypass the JSON parser.
  app.post(
    '/api/payments/webhooks/polar',
    limits.global,
    express.raw({ type: () => true, limit: '1mb' }),
    polarWebhookHandler(ctx),
  );
  app.use(express.json({ limit: '100kb' }));

  const health = healthHandler(ctx);
  app.get('/health', health);

  const api = Router();
  api.get('/health', health);
  api.use(limits.global);
  api.use(authenticate(ctx));
  api.use('/auth', limits.auth, authRoutes(ctx));
  api.use('/users', userRoutes(ctx));
  api.use('/campaigns', campaignRoutes(ctx));
  api.use('/organizations', organizationRoutes(ctx));
  api.use('/referrals', referralRoutes(ctx));
  api.use('/fraud', fraudRoutes(ctx));
  api.use('/links', shortLinkRoutes(ctx, limits.publicRedirect));
  api.use('/webhooks', webhookRoutes(ctx));
  api.use('/payments', paymentRoutes(ctx));
  api.use('/ramps', rampRoutes(ctx));
  api.use('/admin', adminRoutes(ctx));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
