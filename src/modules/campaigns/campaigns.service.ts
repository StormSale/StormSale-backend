import type { Campaign, Organization, User } from '@prisma/client';
import type { AppContext } from '../../core/context';
import { badGateway, forbidden, notFound } from '../../core/errors';
import { ChainUnavailableError, type OnChainCampaign } from '../../stellar/chain';

const STROOPS_PER_XLM = 10_000_000;

export interface CampaignMetadataInput {
  campaignId: number;
  txHash: string;
  name: string;
  description?: string;
  productUrl?: string;
  brand?: string;
  advertiserAddress?: string;
  organizationId?: string;
}

type CampaignWithRelations = Campaign & { advertiser?: User | null; organization?: Organization | null };

/** API shape for a campaign. `campaignId` is the on-chain (Soroban) id the frontend uses. */
export function serializeCampaign(campaign: CampaignWithRelations) {
  const campaignId = Number(campaign.onChainId);
  return {
    id: campaign.id,
    campaignId: Number.isSafeInteger(campaignId) ? campaignId : null,
    onChainId: campaign.onChainId,
    txHash: campaign.txHash,
    name: campaign.title,
    description: campaign.description || null,
    productUrl: campaign.productUrl,
    brand: campaign.brand,
    audience: campaign.audience,
    advertiserAddress: campaign.advertiser?.walletAddress ?? null,
    organizationId: campaign.organizationId,
    // Display mirrors captured from the contract at registration time; read
    // the contract for authoritative, current values.
    onChainSnapshot: {
      commissionRatePercent: campaign.commissionRate,
      clearingPeriodSecs: campaign.clearingPeriod,
      budgetXlm: campaign.budget,
      currency: campaign.currency,
    },
    createdAt: campaign.createdAt,
    updatedAt: campaign.updatedAt,
  };
}

export class CampaignsService {
  constructor(private readonly ctx: AppContext) {}

  /** Returns the on-chain campaign, null if it does not exist, or undefined if the chain is not configured. */
  private async readOnChain(campaignId: number): Promise<OnChainCampaign | null | undefined> {
    if (!this.ctx.chain.configured) return undefined;
    try {
      return await this.ctx.chain.getCampaign(campaignId);
    } catch (err) {
      if (err instanceof ChainUnavailableError) throw badGateway('Could not verify the campaign on-chain; try again');
      throw err;
    }
  }

  /**
   * Creates or updates the off-chain metadata for an on-chain campaign.
   * Only the campaign's on-chain advertiser (the authenticated wallet) may do so.
   */
  async upsertMetadata(callerAddress: string, input: CampaignMetadataInput) {
    const { db } = this.ctx;
    if (input.advertiserAddress && input.advertiserAddress !== callerAddress) {
      throw forbidden('advertiserAddress must be the signed-in wallet');
    }

    const onChain = await this.readOnChain(input.campaignId);
    if (onChain === null) throw notFound(`Campaign #${input.campaignId} does not exist on-chain`);
    if (onChain && onChain.advertiser !== callerAddress) {
      throw forbidden('Only the campaign advertiser can publish its metadata');
    }

    const onChainId = String(input.campaignId);
    const existing = await db.campaign.findUnique({ where: { onChainId }, include: { advertiser: true } });
    if (existing && existing.advertiser.walletAddress !== callerAddress) {
      throw forbidden('This campaign is registered to a different advertiser');
    }

    if (input.organizationId) {
      const member = await db.teamMember.findUnique({
        where: { organizationId_walletAddress: { organizationId: input.organizationId, walletAddress: callerAddress } },
      });
      if (!member || !['ADMIN', 'MARKETING_MANAGER'].includes(member.role)) {
        throw forbidden('You must be an ADMIN or MARKETING_MANAGER of that organization');
      }
    }

    const advertiser = await db.user.upsert({
      where: { walletAddress: callerAddress },
      create: { walletAddress: callerAddress, role: 'ADVERTISER' },
      update: {},
    });

    const metadata = {
      title: input.name,
      description: input.description ?? '',
      txHash: input.txHash,
      productUrl: input.productUrl ?? null,
      brand: input.brand ?? null,
      ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
      ...(onChain
        ? {
            audience: onChain.audience,
            commissionRate: onChain.commissionRateBps / 100,
            clearingPeriod: onChain.clearingPeriodSecs,
            budget: Number(onChain.budgetStroops) / STROOPS_PER_XLM,
            currency: 'XLM',
          }
        : {}),
    };

    const campaign = await db.campaign.upsert({
      where: { onChainId },
      create: { onChainId, advertiserId: advertiser.id, ...metadata },
      update: metadata,
      include: { advertiser: true, organization: true },
    });
    return { campaign: serializeCampaign(campaign), created: !existing, verifiedOnChain: Boolean(onChain) };
  }

  /** Looks a campaign up by on-chain id (numeric) or internal id (uuid). */
  async get(idOrCampaignId: string) {
    const where = /^\d+$/.test(idOrCampaignId) ? { onChainId: String(Number(idOrCampaignId)) } : { id: idOrCampaignId };
    const campaign = await this.ctx.db.campaign.findUnique({ where, include: { advertiser: true, organization: true } });
    if (!campaign) throw notFound('Campaign not found');
    return serializeCampaign(campaign);
  }

  async list(filters: {
    audience?: 'B2B' | 'B2C';
    organizationId?: string;
    advertiser?: string;
    limit: number;
    cursor?: string;
  }) {
    const rows = await this.ctx.db.campaign.findMany({
      where: {
        ...(filters.audience ? { audience: filters.audience } : {}),
        ...(filters.organizationId ? { organizationId: filters.organizationId } : {}),
        ...(filters.advertiser ? { advertiser: { walletAddress: filters.advertiser } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filters.limit + 1,
      ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
      include: { advertiser: true, organization: true },
    });
    return rows.map(serializeCampaign);
  }

  /** Resolves a campaign reference (on-chain id or uuid) to the internal id. */
  async resolveId(ref: string): Promise<string> {
    return (await this.get(ref)).id;
  }
}
