import { OrgRole } from '@prisma/client';
import { prisma } from '../config/prisma';

const STROOPS_PER_XLM = 10_000_000;
export const BUDGET_APPROVER_ROLES: readonly OrgRole[] = ['FINANCE', 'ADMIN'] as const;

export interface CreateCampaignInput {
  title: string;
  description: string;
  tags: string;
  onChainId: string;
  advertiserWallet: string;
  audience?: 'B2B' | 'B2C';
  budget?: number;
  currency?: string;
  commissionRate?: number;
  clearingPeriod?: number;
  organizationId?: string;
}

export interface RefillEscrowParams {
  method: 'refill_escrow';
  campaignOnChainId: string;
  amountXlm: number;
  amountStroops: string;
  currency: string;
  approverWallet: string;
}

export function canApproveBudgetIncrease(role: OrgRole | null | undefined): boolean {
  return Boolean(role && BUDGET_APPROVER_ROLES.includes(role));
}

export function buildRefillEscrowParams(options: {
  campaignOnChainId: string;
  requestedAmount: number;
  currency: string;
  approverWallet: string;
}): RefillEscrowParams {
  if (!Number.isFinite(options.requestedAmount) || options.requestedAmount <= 0) {
    throw new Error('requestedAmount must be a positive number');
  }
  const amountStroops = BigInt(Math.round(options.requestedAmount * STROOPS_PER_XLM)).toString();
  return {
    method: 'refill_escrow',
    campaignOnChainId: options.campaignOnChainId,
    amountXlm: options.requestedAmount,
    amountStroops,
    currency: options.currency,
    approverWallet: options.approverWallet.toLowerCase()
  };
}

export function evaluateBudgetDecision(options: {
  currentStatus: 'pending' | 'approved' | 'rejected';
  approverRole: OrgRole | null | undefined;
  decision: 'approved' | 'rejected';
  rejectionNote?: string;
}): { status: 'approved' | 'rejected'; rejectionNote: string | null } {
  if (!canApproveBudgetIncrease(options.approverRole)) {
    throw new Error('Forbidden: only FINANCE or ADMIN members can approve or reject budget increases');
  }
  if (options.currentStatus !== 'pending') {
    throw new Error(`Budget increase request is already ${options.currentStatus}`);
  }
  if (options.decision === 'rejected' && (!options.rejectionNote || !options.rejectionNote.trim())) {
    throw new Error('rejectionNote is required when rejecting a budget request');
  }
  return {
    status: options.decision,
    rejectionNote: options.decision === 'rejected' ? options.rejectionNote!.trim() : null
  };
}

export class CampaignService {
  async createCampaign(data: CreateCampaignInput) {
    let user = await prisma.user.findUnique({
      where: { walletAddress: data.advertiserWallet.toLowerCase() }
    });
    if (!user) {
      user = await prisma.user.create({
        data: { walletAddress: data.advertiserWallet.toLowerCase(), role: 'ADVERTISER' }
      });
    }
    return prisma.campaign.create({
      data: {
        title: data.title,
        description: data.description,
        tags: data.tags,
        onChainId: data.onChainId,
        audience: data.audience || 'B2C',
        budget: data.budget ?? 0.0,
        currency: data.currency || 'XLM',
        commissionRate: data.commissionRate ?? 10.0,
        clearingPeriod: data.clearingPeriod ?? 86400,
        organizationId: data.organizationId,
        advertiserId: user.id
      }
    });
  }

  async getCampaign(id: string) {
    return prisma.campaign.findUnique({
      where: { id },
      include: { advertiser: true, organization: true }
    });
  }

  async listCampaigns(filters?: { audience?: 'B2B' | 'B2C'; organizationId?: string }) {
    const where: Record<string, string> = {};
    if (filters?.audience) where.audience = filters.audience;
    if (filters?.organizationId) where.organizationId = filters.organizationId;
    return prisma.campaign.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { advertiser: true, organization: true }
    });
  }

  async createBudgetIncreaseRequest(campaignId: string, requestedAmount: number, requesterWallet: string) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new Error('Campaign not found');

    const model = (prisma as unknown as Record<string, { create: (a: unknown) => Promise<unknown> }>).budgetIncreaseRequest;
    return model.create({
      data: {
        campaignId,
        requestedAmount,
        requesterWallet: requesterWallet.toLowerCase(),
        status: 'pending'
      }
    });
  }

  async approveBudgetIncreaseRequest(
    campaignId: string,
    requestId: string,
    approverWallet: string,
    approverRole: OrgRole | null
  ) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new Error('Campaign not found');

    const model = (prisma as unknown as Record<string, {
      findUnique: (a: unknown) => Promise<{ id: string; campaignId: string; requestedAmount: number; status: 'pending' | 'approved' | 'rejected' } | null>;
      update: (a: unknown) => Promise<unknown>;
    }>).budgetIncreaseRequest;

    const existing = await model.findUnique({ where: { id: requestId } });
    if (!existing || existing.campaignId !== campaignId) {
      throw new Error('Budget request not found');
    }

    evaluateBudgetDecision({
      currentStatus: existing.status,
      approverRole,
      decision: 'approved'
    });

    const updated = await model.update({
      where: { id: requestId },
      data: { status: 'approved', approverWallet: approverWallet.toLowerCase() }
    });

    const refillEscrowParams = buildRefillEscrowParams({
      campaignOnChainId: campaign.onChainId,
      requestedAmount: existing.requestedAmount,
      currency: campaign.currency,
      approverWallet
    });

    return { request: updated, refillEscrowParams };
  }
}
