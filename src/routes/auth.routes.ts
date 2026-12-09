import { Router } from 'express';
import { AuthController } from '../controllers/auth.controller';

const router = Router();
const authController = new AuthController();

router.get('/challenge', authController.getChallenge);
router.post('/challenge', authController.getChallenge);
router.post('/token', authController.issueToken);

export default router;
