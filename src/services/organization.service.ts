import { OrgRole } from '@prisma/client';
import { prisma } from '../config/prisma';

export type OrgAuditAction = 'MEMBER_ADDED' | 'ROLE_UPDATED' | 'MEMBER_REMOVED';

export interface CreateOrgInput {
  name: string;
  ownerAddress: string;
}

export interface AddTeamMemberInput {
  walletAddress: string;
  name: string;
  role: OrgRole;
  addedBy: string;
  ipAddress?: string;
}

export interface OrgAuditEntry {
  id?: string;
  orgId: string;
  actorWallet: string;
  action: OrgAuditAction;
  targetWallet: string;
  previousRole: OrgRole | null;
  newRole: OrgRole | null;
  ipAddress: string | null;
  timestamp: Date;
}

export interface AuditLogQueryOptions {
  page?: number;
  limit?: number;
  from?: Date;
  to?: Date;
}

export function normalizeAuditPagination(options: AuditLogQueryOptions = {}) {
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 25)));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

export function paginateAndFilterAuditLogs(
  logs: OrgAuditEntry[],
  options: AuditLogQueryOptions = {}
) {
  const { page, limit, skip } = normalizeAuditPagination(options);
  const filtered = logs
    .filter((entry) => {
      if (options.from && entry.timestamp.getTime() < options.from.getTime()) return false;
      if (options.to && entry.timestamp.getTime() > options.to.getTime()) return false;
      return true;
    })
    .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

  const total = filtered.length;
  const items = filtered.slice(skip, skip + limit);
  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
}

export function buildAuditLogPayload(params: {
  orgId: string;
  actorWallet: string;
  action: OrgAuditAction;
  targetWallet: string;
  previousRole?: OrgRole | null;
  newRole?: OrgRole | null;
  ipAddress?: string | null;
}): Omit<OrgAuditEntry, 'id' | 'timestamp'> {
  return {
    orgId: params.orgId,
    actorWallet: params.actorWallet.toLowerCase(),
    action: params.action,
    targetWallet: params.targetWallet.toLowerCase(),
    previousRole: params.previousRole ?? null,
    newRole: params.newRole ?? null,
    ipAddress: params.ipAddress ?? null
  };
}

export class OrganizationService {
  async createOrganization(data: CreateOrgInput) {
    return prisma.organization.create({
      data: { name: data.name, ownerAddress: data.ownerAddress.toLowerCase() }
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

    return prisma.$transaction(async (tx) => {
      const member = await tx.teamMember.create({
        data: {
          organizationId: orgId,
          walletAddress: data.walletAddress.toLowerCase(),
          name: data.name,
          role: data.role,
          addedBy: data.addedBy.toLowerCase(),
          status: 'verified'
        }
      });

      const auditModel = (tx as unknown as Record<string, { create: (a: unknown) => Promise<unknown> }>).orgAuditLog;
      await auditModel.create({
        data: buildAuditLogPayload({
          orgId,
          actorWallet: data.addedBy,
          action: 'MEMBER_ADDED',
          targetWallet: data.walletAddress,
          previousRole: null,
          newRole: data.role,
          ipAddress: data.ipAddress
        })
      });

      return member;
    });
  }

  async getTeamMembers(orgId: string) {
    return prisma.teamMember.findMany({ where: { organizationId: orgId } });
  }

  async removeTeamMember(orgId: string, memberId: string, actorWallet?: string, ipAddress?: string) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.teamMember.findUnique({ where: { id: memberId } });
      if (!existing) throw new Error('Team member not found');

      await tx.teamMember.delete({ where: { id: memberId } });

      const auditModel = (tx as unknown as Record<string, { create: (a: unknown) => Promise<unknown> }>).orgAuditLog;
      await auditModel.create({
        data: buildAuditLogPayload({
          orgId,
          actorWallet: actorWallet || existing.addedBy,
          action: 'MEMBER_REMOVED',
          targetWallet: existing.walletAddress,
          previousRole: existing.role,
          newRole: null,
          ipAddress
        })
      });
    });
  }

  async getAuditLogs(orgId: string, options: AuditLogQueryOptions = {}) {
    const { page, limit, skip } = normalizeAuditPagination(options);
    const where: Record<string, unknown> = { orgId };
    if (options.from || options.to) {
      where.timestamp = {
        ...(options.from ? { gte: options.from } : {}),
        ...(options.to ? { lte: options.to } : {})
      };
    }

    const auditModel = (prisma as unknown as Record<string, {
      findMany: (a: unknown) => Promise<OrgAuditEntry[]>;
      count: (a: unknown) => Promise<number>;
    }>).orgAuditLog;

    const [items, total] = await Promise.all([
      auditModel.findMany({ where, orderBy: { timestamp: 'desc' }, skip, take: limit }),
      auditModel.count({ where })
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    };
  }
}
