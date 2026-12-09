import { prisma } from '../config/prisma';

export const OWNERSHIP_TRANSFER_TTL_HOURS = 72;
export const OWNERSHIP_TRANSFER_TTL_MS = OWNERSHIP_TRANSFER_TTL_HOURS * 3600 * 1000;

export interface CreateOrgInput {
  name: string;
  ownerAddress: string;
}

export interface AddTeamMemberInput {
  walletAddress: string;
  name: string;
  role: 'ADMIN' | 'MARKETING_MANAGER' | 'EDITOR' | 'FINANCE' | 'VIEWER';
  addedBy: string;
}

export interface OrgOwnershipState {
  id: string;
  ownerAddress: string;
  pendingOwnerAddress?: string | null;
  transferInitiatedAt?: Date | null;
}

export function isOwnershipTransferExpired(
  transferInitiatedAt: Date | null | undefined,
  now: Date = new Date()
): boolean {
  if (!transferInitiatedAt) return true;
  return now.getTime() - transferInitiatedAt.getTime() > OWNERSHIP_TRANSFER_TTL_MS;
}

export function validateTransferInitiation(
  org: OrgOwnershipState,
  actorWallet: string,
  newOwnerWallet: string
): { newOwnerLower: string } {
  const actorLower = actorWallet.trim().toLowerCase();
  const newOwnerLower = newOwnerWallet.trim().toLowerCase();
  if (org.ownerAddress.toLowerCase() !== actorLower) {
    throw new Error('Forbidden: only the current organization owner can initiate ownership transfer');
  }
  if (org.ownerAddress.toLowerCase() === newOwnerLower) {
    throw new Error('New owner address must be different from current owner');
  }
  return { newOwnerLower };
}

export function validateTransferClaim(
  org: OrgOwnershipState,
  claimingWallet: string,
  now: Date = new Date()
): { previousOwnerLower: string; newOwnerLower: string } {
  if (!org.pendingOwnerAddress || !org.transferInitiatedAt) {
    throw new Error('No pending ownership transfer found');
  }
  if (isOwnershipTransferExpired(org.transferInitiatedAt, now)) {
    throw new Error('Ownership transfer window (72h) has expired');
  }
  const claimantLower = claimingWallet.trim().toLowerCase();
  if (org.pendingOwnerAddress.toLowerCase() !== claimantLower) {
    throw new Error('Forbidden: only the nominated pending owner can claim ownership');
  }
  return {
    previousOwnerLower: org.ownerAddress.toLowerCase(),
    newOwnerLower: claimantLower
  };
}

export function validateTransferCancel(org: OrgOwnershipState, actorWallet: string): void {
  if (org.ownerAddress.toLowerCase() !== actorWallet.trim().toLowerCase()) {
    throw new Error('Forbidden: only the current organization owner can cancel ownership transfer');
  }
  if (!org.pendingOwnerAddress) {
    throw new Error('No pending ownership transfer to cancel');
  }
}

export class OrganizationService {
  async createOrganization(data: CreateOrgInput) {
    return prisma.organization.create({
      data: {
        name: data.name,
        ownerAddress: data.ownerAddress.toLowerCase()
      }
    });
  }

  async getOrganization(id: string) {
    return prisma.organization.findUnique({
      where: { id },
      include: { members: true, campaigns: true, webhooks: true }
    });
  }

  async listOrganizationsByOwner(ownerAddress: string) {
    return prisma.organization.findMany({
      where: { ownerAddress: ownerAddress.toLowerCase() },
      include: { members: true }
    });
  }

  async addTeamMember(orgId: string, data: AddTeamMemberInput) {
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) throw new Error('Organization not found');

    return prisma.teamMember.create({
      data: {
        organizationId: orgId,
        walletAddress: data.walletAddress.toLowerCase(),
        name: data.name,
        role: data.role,
        addedBy: data.addedBy.toLowerCase(),
        status: 'verified'
      }
    });
  }

  async getTeamMembers(orgId: string) {
    return prisma.teamMember.findMany({ where: { organizationId: orgId } });
  }

  async removeTeamMember(orgId: string, memberId: string) {
    return prisma.teamMember.delete({ where: { id: memberId } });
  }

  async initiateOwnershipTransfer(
    orgId: string,
    actorWallet: string,
    newOwnerAddress: string,
    now: Date = new Date()
  ) {
    const org = (await prisma.organization.findUnique({
      where: { id: orgId }
    })) as unknown as OrgOwnershipState | null;
    if (!org) throw new Error('Organization not found');

    const { newOwnerLower } = validateTransferInitiation(org, actorWallet, newOwnerAddress);
    const expiresAt = new Date(now.getTime() + OWNERSHIP_TRANSFER_TTL_MS);

    await prisma.organization.update({
      where: { id: orgId },
      data: {
        pendingOwnerAddress: newOwnerLower,
        transferInitiatedAt: now
      } as Record<string, unknown>
    });

    return {
      organizationId: orgId,
      ownerAddress: org.ownerAddress,
      pendingOwnerAddress: newOwnerLower,
      transferInitiatedAt: now,
      expiresAt
    };
  }

  async claimOwnershipTransfer(
    orgId: string,
    claimingWallet: string,
    now: Date = new Date()
  ) {
    const org = (await prisma.organization.findUnique({
      where: { id: orgId }
    })) as unknown as OrgOwnershipState | null;
    if (!org) throw new Error('Organization not found');

    const { previousOwnerLower, newOwnerLower } = validateTransferClaim(org, claimingWallet, now);

    await prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: orgId },
        data: {
          ownerAddress: newOwnerLower,
          pendingOwnerAddress: null,
          transferInitiatedAt: null
        } as Record<string, unknown>
      });

      // Demote previous owner to ADMIN seat
      await tx.teamMember.upsert({
        where: {
          organizationId_walletAddress: {
            organizationId: orgId,
            walletAddress: previousOwnerLower
          }
        },
        update: { role: 'ADMIN', status: 'verified' },
        create: {
          organizationId: orgId,
          walletAddress: previousOwnerLower,
          name: 'Previous Owner',
          role: 'ADMIN',
          addedBy: newOwnerLower,
          status: 'verified'
        }
      });
    });

    return {
      organizationId: orgId,
      newOwnerAddress: newOwnerLower,
      previousOwnerAddress: previousOwnerLower,
      previousOwnerNewRole: 'ADMIN',
      claimedAt: now
    };
  }

  async cancelOwnershipTransfer(orgId: string, actorWallet: string) {
    const org = (await prisma.organization.findUnique({
      where: { id: orgId }
    })) as unknown as OrgOwnershipState | null;
    if (!org) throw new Error('Organization not found');

    validateTransferCancel(org, actorWallet);

    await prisma.organization.update({
      where: { id: orgId },
      data: {
        pendingOwnerAddress: null,
        transferInitiatedAt: null
      } as Record<string, unknown>
    });

    return { organizationId: orgId, cancelled: true };
  }
}
