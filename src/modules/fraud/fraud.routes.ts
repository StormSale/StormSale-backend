import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { forbidden, notFound } from '../../core/errors';
import { param } from '../../core/http';
import { currentAddress, requireAdmin, requireAuth } from '../../core/middleware/auth';
import { accountAddressSchema } from '../../stellar/address';
import { CampaignsService } from '../campaigns/campaigns.service';
import { recordAdminAction } from '../admin/audit-log';
import { scoreRisk } from './risk-score';

/**
 * Fraud telemetry is operator tooling. Scores are only as trustworthy as their
 * inputs, so submitting telemetry and pausing affiliates are platform-admin
 * actions; an affiliate may read their own profile.
 * Note: the pause flag is advisory (off-chain). It does not block on-chain claims.
 */

const evalSchema = z.object({
  campaignId: z.string().trim().min(1), // on-chain id or internal uuid
  affiliateAddress: accountAddressSchema,
  clickTimestamp: z.string().datetime(),
  conversionTimestamp: z.string().datetime(),
  velocityPerMinute: z.number().nonnegative().optional(),
  campaignMeanVelocity: z.number().nonnegative().optional(),
  campaignStdDev: z.number().positive().optional(),
});

const pauseSchema = z.object({ isPaused: z.boolean(), reason: z.string().trim().max(500).optional() });

export function fraudRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db } = ctx;
  const campaigns = new CampaignsService(ctx);

  router.post('/eval', requireAdmin, async (req, res) => {
    const input = evalSchema.parse(req.body);
    const campaignId = await campaigns.resolveId(input.campaignId);
    const score = scoreRisk(input);
    const latest = await db.fraudRecord.findFirst({
      where: { affiliateAddress: input.affiliateAddress },
      orderBy: { createdAt: 'desc' },
    });
    const record = await db.fraudRecord.create({
      data: {
        campaignId,
        affiliateAddress: input.affiliateAddress,
        riskLevel: score.riskLevel,
        velocityZScore: score.zScore,
        isAnomaly: score.isAnomaly,
        isPaused: Boolean(latest?.isPaused) || score.riskLevel === 'CRITICAL',
        reason: score.reason,
      },
    });
    await recordAdminAction(ctx, {
      actor: currentAddress(req),
      action: 'FRAUD_EVAL',
      target: input.affiliateAddress,
      reason: score.reason,
      metadata: { riskLevel: score.riskLevel, campaignId: input.campaignId },
    });
    res.json(record);
  });

  router.get('/affiliate/:affiliateAddress', requireAuth, async (req, res) => {
    const affiliate = param(accountAddressSchema, req.params.affiliateAddress, 'affiliateAddress');
    if (affiliate !== currentAddress(req) && !req.auth!.isAdmin) {
      throw forbidden('You can only view your own risk profile');
    }
    const records = await db.fraudRecord.findMany({ where: { affiliateAddress: affiliate }, orderBy: { createdAt: 'desc' } });
    const latest = records[0] ?? null;
    res.json({
      affiliateAddress: affiliate,
      isPaused: latest?.isPaused ?? false,
      currentRiskLevel: latest?.riskLevel ?? 'LOW',
      totalEvaluations: records.length,
      anomaliesDetected: records.filter((r) => r.isAnomaly).length,
      latestRecord: latest,
      history: records.slice(0, 10),
    });
  });

  router.post('/affiliate/:affiliateAddress/pause', requireAdmin, async (req, res) => {
    const affiliate = param(accountAddressSchema, req.params.affiliateAddress, 'affiliateAddress');
    const { isPaused, reason } = pauseSchema.parse(req.body);
    const result = await db.fraudRecord.updateMany({
      where: { affiliateAddress: affiliate },
      data: { isPaused, reason: reason || (isPaused ? 'Manually paused by operator' : 'Manually unpaused') },
    });
    if (result.count === 0) throw notFound('No fraud records exist for this affiliate; evaluate before pausing');
    await recordAdminAction(ctx, {
      actor: currentAddress(req),
      action: isPaused ? 'AFFILIATE_PAUSE' : 'AFFILIATE_UNPAUSE',
      target: affiliate,
      reason: reason ?? null,
    });
    res.json({ affiliateAddress: affiliate, isPaused, recordsUpdated: result.count, updatedAt: new Date() });
  });

  return router;
}
