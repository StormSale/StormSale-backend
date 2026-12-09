import { Router } from 'express';
import { OrganizationController } from '../controllers/organization.controller';

const router = Router();
const organizationController = new OrganizationController();

router.post('/', organizationController.createOrganization);
router.get('/:id', organizationController.getOrganization);
router.get('/owner/:walletAddress', organizationController.listByOwner);
router.post('/:id/members', organizationController.addTeamMember);
router.get('/:id/members', organizationController.getTeamMembers);
router.delete('/:id/members/:memberId', organizationController.removeTeamMember);
router.post('/:id/transfer/initiate', organizationController.initiateTransfer);
router.post('/:id/transfer/claim', organizationController.claimTransfer);
router.post('/:id/transfer/cancel', organizationController.cancelTransfer);

export default router;
