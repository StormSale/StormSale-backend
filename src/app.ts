import express from 'express';
import cors from 'cors';
import userRoutes from './routes/user.routes';
import campaignRoutes from './routes/campaign.routes';
import organizationRoutes from './routes/organization.routes';
import referralRoutes from './routes/referral.routes';
import fraudRoutes from './routes/fraud.routes';
import shortLinkRoutes from './routes/shortlink.routes';
import webhookRoutes from './routes/webhook.routes';
import {
  createPublicIpRateLimiter,
  createShortLinkRateLimiter,
  createWalletRateLimiter,
} from './middlewares/rateLimiter.middleware';

const app = express();

app.use(cors());
app.use(express.json());

const publicIpLimiter = createPublicIpRateLimiter();
const shortLinkLimiter = createShortLinkRateLimiter();
const walletLimiter = createWalletRateLimiter();

// API Routes
app.use('/api/users', publicIpLimiter, userRoutes);
app.use('/api/campaigns', walletLimiter, campaignRoutes);
app.use('/api/organizations', walletLimiter, organizationRoutes);
app.use('/api/referrals', walletLimiter, referralRoutes);
app.use('/api/fraud', publicIpLimiter, fraudRoutes);
app.use('/api/links', shortLinkLimiter, shortLinkRoutes);
app.use('/api/webhooks', walletLimiter, webhookRoutes);

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date() });
});

export { app };
export default app;
