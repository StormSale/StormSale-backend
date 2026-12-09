import { Router } from 'express';
import { CampaignController } from '../controllers/campaign.controller';

const router = Router();
const campaignController = new CampaignController();

router.post('/', campaignController.createCampaign);
router.get('/:id', campaignController.getCampaign);
router.patch('/:id', campaignController.updateCampaign);
router.get('/', campaignController.listCampaigns);

export default router;
