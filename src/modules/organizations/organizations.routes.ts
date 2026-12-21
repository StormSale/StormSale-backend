import type { OrgRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import type { Db } from '../../core/db';
import { badRequest, forbidden, notFound } from '../../core/errors';
import { param } from '../../core/http';
import { currentAddress, requireAuth } from '../../core/middleware/auth';
import { accountAddressSchema } from '../../stellar/address';
import { serializeWebhook } from '../webhooks/webhooks.service';

const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(120),
  // Accepted for backward compatibility; must equal the signed-in wallet.
  ownerAddress: accountAddressSchema.optional(),
});

const addMemberSchema = z.object({
  walletAddress: accountAddressSchema,
  name: z.string().trim().min(1).max(120),
  role: z.enum(['ADMIN', 'MARKETING_MANAGER', 'EDITOR', 'FINANCE', 'VIEWER']),
});

const uuid = z.string().uuid();

/** Returns the caller's membership, enforcing the allowed roles (platform admins pass). */
export async function requireOrgRole(
  db: Db,
  organizationId: string,
  address: string,
  isPlatformAdmin: boolean,
  allowed?: OrgRole[],
) {
  const org = await db.organization.findUnique({ where: { id: organizationId } });
  if (!org) throw notFound('Organization not found');
  if (isPlatformAdmin) return org;
  const member = await db.teamMember.findUnique({
    where: { organizationId_walletAddress: { organizationId, walletAddress: address } },
  });
  if (!member) throw forbidden('You are not a member of this organization');
  if (allowed && !allowed.includes(member.role)) {
    throw forbidden(`Requires one of these organization roles: ${allowed.join(', ')}`);
  }
  return org;
}

export function organizationRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db } = ctx;
  router.use(requireAuth);

  router.post('/', async (req, res) => {
    const caller = currentAddress(req);
    const { name, ownerAddress } = createOrgSchema.parse(req.body);
    if (ownerAddress && ownerAddress !== caller) throw forbidden('ownerAddress must be the signed-in wallet');

    const org = await db.$transaction(async (tx) => {
      const created = await tx.organization.create({ data: { name, ownerAddress: caller } });
      await tx.teamMember.create({
        data: { organizationId: created.id, walletAddress: caller, name: 'Owner', role: 'ADMIN', addedBy: caller },
      });
      return tx.organization.findUniqueOrThrow({ where: { id: created.id }, include: { members: true } });
    });
    res.status(201).json(org);
  });

  // Organizations the signed-in wallet belongs to. The path parameter must be the caller.
  router.get('/owner/:walletAddress', async (req, res) => {
    const caller = currentAddress(req);
    const walletAddress = param(accountAddressSchema, req.params.walletAddress, 'walletAddress');
    if (walletAddress !== caller && !req.auth!.isAdmin) throw forbidden('You can only list your own organizations');
    const orgs = await db.organization.findMany({
      where: { members: { some: { walletAddress } } },
      include: { members: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json(orgs);
  });

  router.get('/:id', async (req, res) => {
    const id = param(uuid, req.params.id, 'id');
    await requireOrgRole(db, id, currentAddress(req), req.auth!.isAdmin);
    const org = await db.organization.findUniqueOrThrow({
      where: { id },
      include: { members: true, campaigns: true, webhooks: true },
    });
    res.json({ ...org, webhooks: org.webhooks.map(serializeWebhook) });
  });

  router.get('/:id/members', async (req, res) => {
    const id = param(uuid, req.params.id, 'id');
    await requireOrgRole(db, id, currentAddress(req), req.auth!.isAdmin);
    res.json(await db.teamMember.findMany({ where: { organizationId: id }, orderBy: { createdAt: 'asc' } }));
  });

  router.post('/:id/members', async (req, res) => {
    const id = param(uuid, req.params.id, 'id');
    const caller = currentAddress(req);
    await requireOrgRole(db, id, caller, req.auth!.isAdmin, ['ADMIN']);
    const input = addMemberSchema.parse(req.body);
    const member = await db.teamMember.create({
      data: { organizationId: id, ...input, addedBy: caller, status: 'verified' },
    });
    res.status(201).json(member);
  });

  router.delete('/:id/members/:memberId', async (req, res) => {
    const id = param(uuid, req.params.id, 'id');
    const memberId = param(uuid, req.params.memberId, 'memberId');
    const org = await requireOrgRole(db, id, currentAddress(req), req.auth!.isAdmin, ['ADMIN']);
    const member = await db.teamMember.findFirst({ where: { id: memberId, organizationId: id } });
    if (!member) throw notFound('Member not found in this organization');
    if (member.walletAddress === org.ownerAddress) throw badRequest('The organization owner cannot be removed');
    await db.teamMember.delete({ where: { id: member.id } });
    res.json({ success: true, removedMemberId: member.id });
  });

  return router;
}
