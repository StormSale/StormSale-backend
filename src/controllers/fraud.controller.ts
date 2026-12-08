import crypto from 'crypto';
import { Request, Response } from 'express';
import { FraudService } from '../services/fraud.service';
import { z } from 'zod';

const fraudService = new FraudService();

const evalFraudSchema = z.object({
  campaignId: z.string().min(1),
  affiliateAddress: z.string().regex(/^G[A-Z2-7]{55}$/, "Invalid Stellar affiliate address"),
  clickTimestamp: z.string().datetime(),
  conversionTimestamp: z.string().datetime(),
  ipHash: z.string().min(8),
  velocityPerMinute: z.number().nonnegative().optional(),
  campaignMeanVelocity: z.number().nonnegative().optional(),
  campaignStdDev: z.number().positive().optional()
});

const pauseAffiliateSchema = z.object({
  isPaused: z.boolean(),
  reason: z.string().optional()
});


const mlBatchScoreItemSchema = z.object({
  affiliateAddress: z.string().regex(/^G[A-Z2-7]{55}$/, "Invalid Stellar affiliate address"),
  campaignId: z.string().min(1),
  mlAnomalyScore: z.number().min(0).max(1),
  modelVersion: z.string().min(1).max(64),
});

const mlBatchScoresSchema = z.object({
  scores: z.array(mlBatchScoreItemSchema).min(1).max(500),
});

function verifyInternalServiceToken(req: Request): boolean {
  const expected = process.env.INTERNAL_SERVICE_TOKEN || 'stormsale-internal-ml-token';
  const headerToken =
    (typeof req.headers['x-internal-service-token'] === 'string'
      ? req.headers['x-internal-service-token']
      : undefined) ??
    (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice('Bearer '.length).trim()
      : undefined);

  if (!headerToken) return false;
  const a = Buffer.from(headerToken);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class FraudController {
  async evaluateRisk(req: Request, res: Response) {
    try {
      const parsed = evalFraudSchema.parse(req.body);
      const record = await fraudService.evaluateRisk(parsed);
      res.status(200).json(record);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: (error as z.ZodError).issues });
        return;
      }
      res.status(500).json({ error: error.message });
    }
  }

  async getProfile(req: Request, res: Response) {
    try {
      const { affiliateAddress } = req.params;
      const profile = await fraudService.getAffiliateRiskProfile(affiliateAddress as string);
      res.status(200).json(profile);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }

  async setPauseStatus(req: Request, res: Response) {
    try {
      const { affiliateAddress } = req.params;
      const parsed = pauseAffiliateSchema.parse(req.body);
      const result = await fraudService.setAffiliatePauseStatus(
        affiliateAddress as string,
        parsed.isPaused,
        parsed.reason
      );
      res.status(200).json(result);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: (error as z.ZodError).issues });
        return;
      }
      res.status(500).json({ error: error.message });
    }
  }

  async ingestBatchScores(req: Request, res: Response) {
    if (!verifyInternalServiceToken(req)) {
      res.status(401).json({ error: 'Unauthorized: invalid or missing internal service token' });
      return;
    }

    try {
      const payload = Array.isArray(req.body) ? { scores: req.body } : req.body;
      const parsed = mlBatchScoresSchema.parse(payload);
      const summary = await fraudService.ingestMlAnomalyScores(parsed.scores);
      res.status(200).json(summary);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Internal server error';
      res.status(500).json({ error: message });
    }
  }
}
