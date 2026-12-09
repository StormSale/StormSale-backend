import { Request, Response } from 'express';
import { z } from 'zod';
import { OrganizationService } from '../services/organization.service';

const organizationService = new OrganizationService();

const createOrgSchema = z.object({
  name: z.string().min(2),
  ownerAddress: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar owner address')
});

const addMemberSchema = z.object({
  walletAddress: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar member address'),
  name: z.string().min(1),
  role: z.enum(['ADMIN', 'MARKETING_MANAGER', 'EDITOR', 'FINANCE', 'VIEWER']),
  addedBy: z.string().regex(/^G[A-Z2-7]{55}$/, 'Invalid Stellar inviter address')
});

export class OrganizationController {
  async createOrganization(req: Request, res: Response) {
    try {
      const parsed = createOrgSchema.parse(req.body);
      res.status(201).json(await organizationService.createOrganization(parsed));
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
      res.status(200).json(await organizationService.listOrganizationsByOwner(req.params.walletAddress as string));
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async addTeamMember(req: Request, res: Response) {
    try {
      const parsed = addMemberSchema.parse(req.body);
      const member = await organizationService.addTeamMember(req.params.id as string, {
        ...parsed,
        ipAddress: req.ip
      });
      res.status(201).json(member);
    } catch (error: unknown) {
      if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues }); return; }
      if (error instanceof Error && error.message === 'Organization not found') { res.status(404).json({ error: error.message }); return; }
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async getTeamMembers(req: Request, res: Response) {
    try {
      res.status(200).json(await organizationService.getTeamMembers(req.params.id as string));
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async removeTeamMember(req: Request, res: Response) {
    try {
      const actorWallet = req.header('x-wallet-address');
      await organizationService.removeTeamMember(
        req.params.id as string,
        req.params.memberId as string,
        actorWallet,
        req.ip
      );
      res.status(200).json({ success: true, removedMemberId: req.params.memberId });
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }

  async getAuditLogs(req: Request, res: Response) {
    try {
      const page = req.query.page ? Number(req.query.page) : 1;
      const limit = req.query.limit ? Number(req.query.limit) : 25;
      const from = typeof req.query.from === 'string' ? new Date(req.query.from) : undefined;
      const to = typeof req.query.to === 'string' ? new Date(req.query.to) : undefined;

      if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
        res.status(400).json({ error: 'Invalid ISO date format for from/to filter' });
        return;
      }

      const result = await organizationService.getAuditLogs(req.params.id as string, {
        page,
        limit,
        from,
        to
      });
      res.status(200).json(result);
    } catch (error: unknown) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error' });
    }
  }
}
