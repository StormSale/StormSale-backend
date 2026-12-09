import { Request, Response } from 'express';
import { z } from 'zod';
import { ReferralService } from '../services/referral.service';

const referralService = new ReferralService();

const stellarAddressSchema = z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar address');

const registerReferralSchema = z.object({
  recruiterAddress: stellarAddressSchema,
  childAddress: stellarAddressSchema,
  tier: z.number().int().min(1).max(2).optional(),
  overrideRatePercent: z.number().min(0).max(50).optional(),
  directCommissionRatePercent: z.number().min(0).max(100).optional()
});

const calculateSplitSchema = z.object({
  saleAmountXlm: z.number().positive(),
  totalCommissionRatePercent: z.number().positive().max(100),
  sellingAffiliateAddress: stellarAddressSchema,
  recruiterAddress: stellarAddressSchema.optional(),
  overrideRatePercent: z.number().min(0).max(50).optional()
});

const recordSaleSchema = z.object({
  childAddress: stellarAddressSchema,
  saleAmountXlm: z.number().positive(),
  overrideEarnedXlm: z.number().nonnegative()
});

const transferRequestSchema = z.object({
  oldRecruiterAddress: stellarAddressSchema,
  newRecruiterAddress: stellarAddressSchema,
  childAddresses: z.array(stellarAddressSchema).optional(),
  ttlSeconds: z.number().int().positive().max(604800).optional()
});

const transferConfirmSchema = z.object({
  transferId: z.string().min(4),
  oldRecruiterAddress: stellarAddressSchema,
  newRecruiterAddress: stellarAddressSchema,
  childAddresses: z.array(stellarAddressSchema).optional(),
  expiresAt: z.string().min(10),
  oldRecruiterSignature: z.string().min(32),
  newRecruiterSignature: z.string().min(32)
});

export class ReferralController {
  async registerReferral(req: Request, res: Response) {
    try {
      const parsed = registerReferralSchema.parse(req.body);
      const relation = await referralService.registerReferral(parsed);
      res.status(201).json(relation);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to register referral';
      res.status(400).json({ error: message });
    }
  }

  async requestTransfer(req: Request, res: Response) {
    try {
      const parsed = transferRequestSchema.parse(req.body);
      const agreement = referralService.requestRecruiterTransfer(parsed);
      res.status(201).json(agreement);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to create transfer agreement';
      res.status(400).json({ error: message });
    }
  }

  async confirmTransfer(req: Request, res: Response) {
    try {
      const parsed = transferConfirmSchema.parse(req.body);
      const result = await referralService.confirmRecruiterTransfer(parsed);
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Transfer confirmation failed';
      const status = message.toLowerCase().includes('signature') || message.toLowerCase().includes('expired') ? 401 : 400;
      res.status(status).json({ error: message });
    }
  }

  async getRecruiterTree(req: Request, res: Response) {
    try {
      const { recruiterAddress } = req.params;
      const tree = await referralService.getRecruiterTree(recruiterAddress as string);
      res.status(200).json(tree);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to fetch recruiter tree';
      res.status(500).json({ error: message });
    }
  }

  async calculateCommissionSplit(req: Request, res: Response) {
    try {
      const parsed = calculateSplitSchema.parse(req.body);
      const split = referralService.calculateCommissionSplit(parsed);
      res.status(200).json(split);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to calculate split';
      res.status(500).json({ error: message });
    }
  }

  async recordSale(req: Request, res: Response) {
    try {
      const parsed = recordSaleSchema.parse(req.body);
      const updated = await referralService.recordSale(
        parsed.childAddress,
        parsed.saleAmountXlm,
        parsed.overrideEarnedXlm
      );
      if (!updated) {
        res.status(404).json({ error: 'Referral relation not found for child address' });
        return;
      }
      res.status(200).json(updated);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to record sale';
      res.status(500).json({ error: message });
    }
  }
}
