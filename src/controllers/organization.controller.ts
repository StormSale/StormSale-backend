import { Request, Response } from 'express';
import { z } from 'zod';
import { OrganizationService } from '../services/organization.service';

const organizationService = new OrganizationService();
const stellarAddressSchema = z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar address');

const createOrgSchema = z.object({
  name: z.string().min(2, 'Organization name must be at least 2 characters'),
  ownerAddress: stellarAddressSchema
});

const addMemberSchema = z.object({
  walletAddress: stellarAddressSchema,
  name: z.string().min(1, 'Member name is required'),
  role: z.enum(['ADMIN', 'MARKETING_MANAGER', 'EDITOR', 'FINANCE', 'VIEWER']),
  addedBy: stellarAddressSchema
});

const initiateTransferSchema = z.object({
  actorWallet: stellarAddressSchema,
  newOwnerAddress: stellarAddressSchema
});

const claimOrCancelTransferSchema = z.object({
  actorWallet: stellarAddressSchema
});

export class OrganizationController {
  async createOrganization(req: Request, res: Response) {
    try {
      const parsed = createOrgSchema.parse(req.body);
      const org = await organizationService.createOrganization(parsed);
      res.status(201).json(org);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async getOrganization(req: Request, res: Response) {
    try {
      const org = await organizationService.getOrganization(req.params.id as string);
      if (!org) { res.status(404).json({ error: 'Organization not found' }); return; }
      res.status(200).json(org);
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async listByOwner(req: Request, res: Response) {
    try {
      const orgs = await organizationService.listOrganizationsByOwner(req.params.walletAddress as string);
      res.status(200).json(orgs);
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async addTeamMember(req: Request, res: Response) {
    try {
      const parsed = addMemberSchema.parse(req.body);
      const member = await organizationService.addTeamMember(req.params.id as string, parsed);
      res.status(201).json(member);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      if (error instanceof Error && error.message === 'Organization not found') { res.status(404).json({ error: error.message }); return; }
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async getTeamMembers(req: Request, res: Response) {
    try {
      const members = await organizationService.getTeamMembers(req.params.id as string);
      res.status(200).json(members);
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async removeTeamMember(req: Request, res: Response) {
    try {
      await organizationService.removeTeamMember(req.params.id as string, req.params.memberId as string);
      res.status(200).json({ success: true, removedMemberId: req.params.memberId });
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async initiateTransfer(req: Request, res: Response) {
    try {
      const parsed = initiateTransferSchema.parse(req.body);
      const result = await organizationService.initiateOwnershipTransfer(
        req.params.id as string,
        parsed.actorWallet,
        parsed.newOwnerAddress
      );
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      const msg = error instanceof Error ? error.message : 'Transfer initiation failed';
      const status = msg.startsWith('Forbidden') ? 403 : msg === 'Organization not found' ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }

  async claimTransfer(req: Request, res: Response) {
    try {
      const parsed = claimOrCancelTransferSchema.parse(req.body);
      const result = await organizationService.claimOwnershipTransfer(
        req.params.id as string,
        parsed.actorWallet
      );
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      const msg = error instanceof Error ? error.message : 'Transfer claim failed';
      const status = msg.startsWith('Forbidden') ? 403 : msg === 'Organization not found' ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }

  async cancelTransfer(req: Request, res: Response) {
    try {
      const parsed = claimOrCancelTransferSchema.parse(req.body);
      const result = await organizationService.cancelOwnershipTransfer(
        req.params.id as string,
        parsed.actorWallet
      );
      res.status(200).json(result);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      const msg = error instanceof Error ? error.message : 'Transfer cancellation failed';
      const status = msg.startsWith('Forbidden') ? 403 : msg === 'Organization not found' ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }
}
