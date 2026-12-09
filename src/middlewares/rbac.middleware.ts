import { NextFunction, Request, Response } from 'express';
import { OrgRole } from '@prisma/client';
import { prisma } from '../config/prisma';

export type OrganizationCapability =
  | 'campaign:create'
  | 'campaign:edit'
  | 'escrow:refund'
  | 'escrow:refill'
  | 'team:manage'
  | 'analytics:view';

export const ALL_ORGANIZATION_CAPABILITIES: readonly OrganizationCapability[] = [
  'campaign:create',
  'campaign:edit',
  'escrow:refund',
  'escrow:refill',
  'team:manage',
  'analytics:view'
] as const;

export const ROLE_CAPABILITIES: Record<OrgRole, readonly OrganizationCapability[]> = {
  ADMIN: ALL_ORGANIZATION_CAPABILITIES,
  MARKETING_MANAGER: ['campaign:create', 'campaign:edit', 'analytics:view'],
  EDITOR: ['campaign:edit', 'analytics:view'],
  FINANCE: ['escrow:refund', 'escrow:refill', 'analytics:view'],
  VIEWER: ['analytics:view']
};

export interface OrgMembershipRecord {
  organizationId: string;
  walletAddress: string;
  role: OrgRole;
  status: string;
}

export type MembershipLookup = (
  organizationId: string,
  walletAddress: string
) => Promise<OrgMembershipRecord | null>;

export function roleHasCapability(
  role: OrgRole,
  capability: OrganizationCapability
): boolean {
  if (role === 'ADMIN') {
    return true;
  }
  return ROLE_CAPABILITIES[role].includes(capability);
}

const defaultMembershipLookup: MembershipLookup = async (
  organizationId: string,
  walletAddress: string
) => {
  const member = await prisma.teamMember.findUnique({
    where: {
      organizationId_walletAddress: {
        organizationId,
        walletAddress
      }
    }
  });
  if (!member) {
    return null;
  }
  return {
    organizationId: member.organizationId,
    walletAddress: member.walletAddress,
    role: member.role,
    status: member.status
  };
};

function extractOrganizationId(req: Request): string | undefined {
  const paramId = req.params?.id || req.params?.orgId || req.params?.organizationId;
  if (typeof paramId === 'string' && paramId.trim().length > 0) {
    return paramId.trim();
  }
  const body = req.body as Record<string, unknown> | undefined;
  if (body && typeof body.organizationId === 'string' && body.organizationId.trim().length > 0) {
    return body.organizationId.trim();
  }
  return undefined;
}

function extractActorWallet(req: Request): string | undefined {
  const headerWallet = req.header('x-wallet-address');
  if (typeof headerWallet === 'string' && headerWallet.trim().length > 0) {
    return headerWallet.trim();
  }
  const body = req.body as Record<string, unknown> | undefined;
  if (body && typeof body.actorWallet === 'string' && body.actorWallet.trim().length > 0) {
    return body.actorWallet.trim();
  }
  if (body && typeof body.addedBy === 'string' && body.addedBy.trim().length > 0) {
    return body.addedBy.trim();
  }
  return undefined;
}

export function requireOrgCapability(
  capability: OrganizationCapability,
  lookupMembership: MembershipLookup = defaultMembershipLookup
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const organizationId = extractOrganizationId(req);
      if (!organizationId) {
        res.status(400).json({ error: 'Organization ID is required' });
        return;
      }

      const walletAddress = extractActorWallet(req);
      if (!walletAddress) {
        res.status(401).json({ error: 'Authenticated wallet address is required' });
        return;
      }

      const membership = await lookupMembership(organizationId, walletAddress);
      if (!membership || membership.status !== 'verified') {
        res.status(403).json({
          error: 'Forbidden: active organization membership is required',
          capability
        });
        return;
      }

      if (!roleHasCapability(membership.role, capability)) {
        res.status(403).json({
          error: `Forbidden: role ${membership.role} lacks required capability ${capability}`,
          role: membership.role,
          capability
        });
        return;
      }

      next();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Authorization check failed';
      res.status(500).json({ error: message });
    }
  };
}
