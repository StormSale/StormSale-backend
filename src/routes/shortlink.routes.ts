import { Router } from 'express';
import { ShortLinkController } from '../controllers/shortlink.controller';

const router = Router();
const shortLinkController = new ShortLinkController();

router.post('/', shortLinkController.createShortLink);
router.post('/:slug/archive', shortLinkController.archiveShortLink);
router.post('/:slug/reset-stats', shortLinkController.resetShortLinkStats);
router.get('/:slug', shortLinkController.resolveShortLink);
router.get('/affiliate/:affiliateWallet', shortLinkController.getAffiliateLinks);

export default router;

