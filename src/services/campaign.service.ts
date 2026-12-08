import { prisma } from '../config/prisma';
import {
  parseSorobanCampaignEvent,
  type ParsedCampaignEvent,
  type RawSorobanCampaignEvent,
} from '../parsers/sorobanEvent.parser';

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

export class CampaignService {
  async createCampaign(data: CreateCampaignInput) {
    // Ensure advertiser exists
    let user = await prisma.user.findUnique({
      where: { walletAddress: data.advertiserWallet.toLowerCase() }
    });

    if (!user) {
      user = await prisma.user.create({
        data: {
          walletAddress: data.advertiserWallet.toLowerCase(),
          role: "ADVERTISER"
        }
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
    const where: any = {};
    if (filters?.audience) where.audience = filters.audience;
    if (filters?.organizationId) where.organizationId = filters.organizationId;

    return prisma.campaign.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { advertiser: true, organization: true }
    });
  }

  async syncSorobanCampaignEvent(event: RawSorobanCampaignEvent): Promise<{
    parsed: ParsedCampaignEvent;
    campaign: unknown | null;
  } | null> {
    const parsed = parseSorobanCampaignEvent(event);
    if (!parsed) {
      return null;
    }

    if (parsed.type === 'campaign_created') {
      const existing = await prisma.campaign.findUnique({
        where: { onChainId: parsed.onChainId },
      });
      if (existing) {
        const updated = await prisma.campaign.update({
          where: { onChainId: parsed.onChainId },
          data: {
            budget: parsed.budgetXlm,
            audience: parsed.audience,
          },
        });
        return { parsed, campaign: updated };
      }

      const created = await this.createCampaign({
        title: parsed.title || `On-Chain Campaign #${parsed.onChainId}`,
        description:
          parsed.description ||
          `Synchronized from Soroban campaign_created event (${parsed.onChainId})`,
        tags: parsed.tags || 'soroban,onchain',
        onChainId: parsed.onChainId,
        advertiserWallet: parsed.advertiserAddress,
        audience: parsed.audience,
        budget: parsed.budgetXlm,
      });
      return { parsed, campaign: created };
    }

    const existing = await prisma.campaign.findUnique({
      where: { onChainId: parsed.onChainId },
    });
    if (!existing) {
      return { parsed, campaign: null };
    }

    if (parsed.type === 'campaign_funded') {
      const updated = await prisma.campaign.update({
        where: { onChainId: parsed.onChainId },
        data: {
          budget: Number((existing.budget + parsed.addedBudgetXlm).toFixed(7)),
        },
      });
      return { parsed, campaign: updated };
    }

    // operator_updated: append/record operator audit tag on campaign metadata
    const operatorTag = `operator:${parsed.operatorAddress.toLowerCase()}:${parsed.authorized ? 'active' : 'revoked'}`;
    const existingTags = existing.tags
      .split(',')
      .map((t: string) => t.trim())
      .filter((t: string) => t.length > 0 && !t.startsWith(`operator:${parsed.operatorAddress.toLowerCase()}:`));
    existingTags.push(operatorTag);

    const updated = await prisma.campaign.update({
      where: { onChainId: parsed.onChainId },
      data: { tags: existingTags.join(',') },
    });
    return { parsed, campaign: updated };
  }
}
