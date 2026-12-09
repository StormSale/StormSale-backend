import { Router } from 'express';
import { CampaignController } from '../controllers/campaign.controller';

const router = Router();
const campaignController = new CampaignController();

router.post('/', campaignController.createCampaign);
router.get('/:id', campaignController.getCampaign);
router.get('/', campaignController.listCampaigns);
router.post('/:id/budget-requests', campaignController.createBudgetRequest);
router.post('/:id/budget-requests/:requestId/approve', campaignController.approveBudgetRequest);

export default router;
