import { Request, Response } from 'express';
import { AuthorizationError, FraudService } from '../services/fraud.service';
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


const overrideAffiliateSchema = z.object({
  isPaused: z.boolean(),
  notes: z.string().min(3, 'Audit notes must be at least 3 characters').max(1000),
  orgId: z.string().min(1),
  reviewerWallet: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid reviewer Stellar wallet').optional(),
});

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

  async overrideAffiliateStatus(req: Request, res: Response) {
    try {
      const { affiliateAddress } = req.params;
      const parsed = overrideAffiliateSchema.parse(req.body);
      const headerWallet =
        typeof req.headers['x-wallet-address'] === 'string'
          ? req.headers['x-wallet-address'].trim()
          : undefined;
      const reviewerWallet = parsed.reviewerWallet ?? headerWallet;

      if (!reviewerWallet) {
        res.status(401).json({ error: 'Reviewer wallet address is required (body.reviewerWallet or x-wallet-address header)' });
        return;
      }

      const result = await fraudService.overrideAffiliatePauseStatus({
        affiliateAddress: affiliateAddress as string,
        isPaused: parsed.isPaused,
        notes: parsed.notes,
        orgId: parsed.orgId,
        reviewerWallet,
      });
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      if (error instanceof AuthorizationError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : 'Internal server error';
      res.status(500).json({ error: message });
    }
  }
}
