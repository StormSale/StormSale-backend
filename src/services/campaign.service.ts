import { OrgRole } from '@prisma/client';
import { prisma } from '../config/prisma';

export const EDITOR_RESTRICTED_CAMPAIGN_FIELDS = [
  'commissionRate',
  'clearingPeriod'
] as const;

export type RestrictedCampaignField = (typeof EDITOR_RESTRICTED_CAMPAIGN_FIELDS)[number];

export class ForbiddenFinancialEditError extends Error {
  public readonly statusCode = 403;
  public readonly restrictedFields: RestrictedCampaignField[];

  constructor(restrictedFields: RestrictedCampaignField[]) {
    super(
      `Forbidden: EDITOR role cannot modify financial campaign parameters (${restrictedFields.join(', ')})`
    );
    this.name = 'ForbiddenFinancialEditError';
    this.restrictedFields = restrictedFields;
  }
}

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

export interface UpdateCampaignInput {
  title?: string;
  description?: string;
  tags?: string;
  audience?: 'B2B' | 'B2C';
  budget?: number;
  currency?: string;
  commissionRate?: number;
  clearingPeriod?: number;
}

export function getRestrictedFinancialFieldsInPayload(
  payload: UpdateCampaignInput
): RestrictedCampaignField[] {
  const found: RestrictedCampaignField[] = [];
  if (payload.commissionRate !== undefined) {
    found.push('commissionRate');
  }
  if (payload.clearingPeriod !== undefined) {
    found.push('clearingPeriod');
  }
  return found;
}

export function assertEditorFinancialPermissions(
  role: OrgRole | null | undefined,
  payload: UpdateCampaignInput
): void {
  if (role !== 'EDITOR') {
    return;
  }
  const restricted = getRestrictedFinancialFieldsInPayload(payload);
  if (restricted.length > 0) {
    throw new ForbiddenFinancialEditError(restricted);
  }
}

export function sanitizeCampaignUpdateForRole(
  role: OrgRole | null | undefined,
  payload: UpdateCampaignInput
): UpdateCampaignInput {
  if (role !== 'EDITOR') {
    return { ...payload };
  }
  const copy: UpdateCampaignInput = { ...payload };
  delete copy.commissionRate;
  delete copy.clearingPeriod;
  return copy;
}

export class CampaignService {
  async createCampaign(data: CreateCampaignInput) {
    let user = await prisma.user.findUnique({
      where: { walletAddress: data.advertiserWallet.toLowerCase() }
    });

    if (!user) {
      user = await prisma.user.create({
        data: {
          walletAddress: data.advertiserWallet.toLowerCase(),
          role: 'ADVERTISER'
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

  async updateCampaign(
    id: string,
    data: UpdateCampaignInput,
    actorRole?: OrgRole | null
  ) {
    assertEditorFinancialPermissions(actorRole, data);
    const updateData = sanitizeCampaignUpdateForRole(actorRole, data);

    return prisma.campaign.update({
      where: { id },
      data: updateData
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
}
