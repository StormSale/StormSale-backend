import { Router } from 'express';
import { OrganizationController } from '../controllers/organization.controller';
import { requireOrgCapability } from '../middlewares/rbac.middleware';

const router = Router();
const organizationController = new OrganizationController();

router.post('/', organizationController.createOrganization);
router.get('/:id', organizationController.getOrganization);
router.get('/owner/:walletAddress', organizationController.listByOwner);
router.post('/:id/members', requireOrgCapability('team:manage'), organizationController.addTeamMember);
router.get('/:id/members', requireOrgCapability('analytics:view'), organizationController.getTeamMembers);
router.delete('/:id/members/:memberId', requireOrgCapability('team:manage'), organizationController.removeTeamMember);

export default router;
