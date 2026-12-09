import { Request, Response } from 'express';
import { OrgRole } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../config/prisma';
import { CampaignService } from '../services/campaign.service';

const campaignService = new CampaignService();

const createCampaignSchema = z.object({
  title: z.string().min(3),
  description: z.string().min(10),
  tags: z.string(),
  onChainId: z.string(),
  advertiserWallet: z.string().regex(/^[GC][A-Z2-7]{55}$/, 'Invalid Stellar address'),
  audience: z.enum(['B2B', 'B2C']).optional(),
  budget: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  commissionRate: z.number().positive().max(100).optional(),
  clearingPeriod: z.number().int().positive().optional(),
  organizationId: z.string().uuid().or(z.string().min(3)).optional()
});

const budgetRequestSchema = z.object({
  requestedAmount: z.number().positive(),
  requesterWallet: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar wallet')
});

const approveBudgetSchema = z.object({
  approverWallet: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar wallet')
});

export class CampaignController {
  async createCampaign(req: Request, res: Response) {
    try {
      const parsed = createCampaignSchema.parse(req.body);
      res.status(201).json(await campaignService.createCampaign(parsed));
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async getCampaign(req: Request, res: Response) {
    try {
      const campaign = await campaignService.getCampaign(req.params.id as string);
      if (!campaign) { res.status(404).json({ error: 'Campaign not found' }); return; }
      res.status(200).json(campaign);
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async listCampaigns(req: Request, res: Response) {
    try {
      const { audience, organizationId } = req.query;
      const filters: { audience?: 'B2B' | 'B2C'; organizationId?: string } = {};
      if (audience === 'B2B' || audience === 'B2C') filters.audience = audience;
      if (typeof organizationId === 'string') filters.organizationId = organizationId;
      res.status(200).json(await campaignService.listCampaigns(filters));
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async createBudgetRequest(req: Request, res: Response) {
    try {
      const parsed = budgetRequestSchema.parse(req.body);
      const created = await campaignService.createBudgetIncreaseRequest(
        req.params.id as string,
        parsed.requestedAmount,
        parsed.requesterWallet
      );
      res.status(201).json(created);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      const msg = error instanceof Error ? error.message : 'Error';
      res.status(msg === 'Campaign not found' ? 404 : 500).json({ error: msg });
    }
  }

  async approveBudgetRequest(req: Request, res: Response) {
    try {
      const parsed = approveBudgetSchema.parse(req.body);
      const campaign = await campaignService.getCampaign(req.params.id as string);
      if (!campaign) { res.status(404).json({ error: 'Campaign not found' }); return; }

      let role: OrgRole | null = null;
      if (campaign.organizationId) {
        const member = await prisma.teamMember.findUnique({
          where: {
            organizationId_walletAddress: {
              organizationId: campaign.organizationId,
              walletAddress: parsed.approverWallet.toLowerCase()
            }
          }
        });
        role = member?.role ?? null;
      }

      const result = await campaignService.approveBudgetIncreaseRequest(
        req.params.id as string,
        req.params.requestId as string,
        parsed.approverWallet,
        role
      );
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      const msg = error instanceof Error ? error.message : 'Error';
      const status = msg.startsWith('Forbidden') ? 403 : msg.includes('not found') ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }
}
