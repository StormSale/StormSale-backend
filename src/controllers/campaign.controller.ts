import { Request, Response } from 'express';
import { OrgRole } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../config/prisma';
import {
  CampaignService,
  ForbiddenFinancialEditError,
  UpdateCampaignInput
} from '../services/campaign.service';

const defaultCampaignService = new CampaignService();

const createCampaignSchema = z.object({
  title: z.string().min(3),
  description: z.string().min(10),
  tags: z.string(),
  onChainId: z.string(),
  advertiserWallet: z.string().regex(/^[GC][A-Z2-7]{55}$/, 'Invalid Stellar account or contract address'),
  audience: z.enum(['B2B', 'B2C']).optional(),
  budget: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  commissionRate: z.number().positive().max(100).optional(),
  clearingPeriod: z.number().int().positive().optional(),
  organizationId: z.string().uuid().or(z.string().min(3)).optional()
});

const updateCampaignSchema = z.object({
  title: z.string().min(3).optional(),
  description: z.string().min(10).optional(),
  tags: z.string().optional(),
  audience: z.enum(['B2B', 'B2C']).optional(),
  budget: z.number().nonnegative().optional(),
  currency: z.string().optional(),
  commissionRate: z.number().positive().max(100).optional(),
  clearingPeriod: z.number().int().positive().optional()
});

export type OrgRoleResolver = (
  organizationId: string,
  walletAddress: string
) => Promise<OrgRole | null>;

const defaultOrgRoleResolver: OrgRoleResolver = async (organizationId, walletAddress) => {
  const member = await prisma.teamMember.findUnique({
    where: {
      organizationId_walletAddress: {
        organizationId,
        walletAddress
      }
    }
  });
  return member?.role ?? null;
};

export interface CampaignControllerDeps {
  campaignService?: Pick<CampaignService, 'createCampaign' | 'getCampaign' | 'updateCampaign' | 'listCampaigns'>;
  resolveOrgRole?: OrgRoleResolver;
}

export class CampaignController {
  private readonly campaignService: Pick<
    CampaignService,
    'createCampaign' | 'getCampaign' | 'updateCampaign' | 'listCampaigns'
  >;
  private readonly resolveOrgRole: OrgRoleResolver;

  constructor(deps: CampaignControllerDeps = {}) {
    this.campaignService = deps.campaignService ?? defaultCampaignService;
    this.resolveOrgRole = deps.resolveOrgRole ?? defaultOrgRoleResolver;
  }

  createCampaign = async (req: Request, res: Response) => {
    try {
      const parsed = createCampaignSchema.parse(req.body);
      const campaign = await this.campaignService.createCampaign(parsed);
      res.status(201).json(campaign);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to create campaign';
      res.status(500).json({ error: message });
    }
  };

  getCampaign = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const campaign = await this.campaignService.getCampaign(id as string);

      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found' });
        return;
      }

      res.status(200).json(campaign);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to fetch campaign';
      res.status(500).json({ error: message });
    }
  };

  updateCampaign = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const parsed: UpdateCampaignInput = updateCampaignSchema.parse(req.body);
      const existing = await this.campaignService.getCampaign(id as string);

      if (!existing) {
        res.status(404).json({ error: 'Campaign not found' });
        return;
      }

      let actorRole: OrgRole | null = null;
      const actorWallet = req.header('x-wallet-address');
      if (existing.organizationId && actorWallet) {
        actorRole = await this.resolveOrgRole(existing.organizationId, actorWallet.trim());
      }

      const updated = await this.campaignService.updateCampaign(
        id as string,
        parsed,
        actorRole
      );
      res.status(200).json(updated);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: error.issues });
        return;
      }
      if (error instanceof ForbiddenFinancialEditError) {
        res.status(403).json({
          error: error.message,
          restrictedFields: error.restrictedFields
        });
        return;
      }
      const message = error instanceof Error ? error.message : 'Failed to update campaign';
      res.status(500).json({ error: message });
    }
  };

  listCampaigns = async (req: Request, res: Response) => {
    try {
      const { audience, organizationId } = req.query;
      const filters: { audience?: 'B2B' | 'B2C'; organizationId?: string } = {};
      if (audience === 'B2B' || audience === 'B2C') filters.audience = audience;
      if (typeof organizationId === 'string') filters.organizationId = organizationId;

      const campaigns = await this.campaignService.listCampaigns(filters);
      res.status(200).json(campaigns);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to list campaigns';
      res.status(500).json({ error: message });
    }
  };
}
