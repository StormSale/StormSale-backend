import { Router } from 'express';
import { ShortLinkController } from '../controllers/shortlink.controller';

const router = Router();
const shortLinkController = new ShortLinkController();

router.post('/', shortLinkController.createShortLink);
router.get('/affiliate/:affiliateWallet', shortLinkController.getAffiliateLinks);
router.get('/:slug/history', shortLinkController.getLinkEditHistory);
router.patch('/:slug', shortLinkController.updateShortLink);
router.get('/:slug', shortLinkController.resolveShortLink);

export default router;
