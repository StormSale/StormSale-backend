import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import userRoutes from './routes/user.routes';
import campaignRoutes from './routes/campaign.routes';
import organizationRoutes from './routes/organization.routes';
import referralRoutes from './routes/referral.routes';
import fraudRoutes from './routes/fraud.routes';
import shortLinkRoutes from './routes/shortlink.routes';
import webhookRoutes from './routes/webhook.routes';

export const PAYLOAD_BYTE_LIMIT = '100kb';

const app = express();

app.use(cors());
app.use(express.json({ limit: PAYLOAD_BYTE_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: PAYLOAD_BYTE_LIMIT }));

// API Routes
app.use('/api/users', userRoutes);
app.use('/api/campaigns', campaignRoutes);
app.use('/api/organizations', organizationRoutes);
app.use('/api/referrals', referralRoutes);
app.use('/api/fraud', fraudRoutes);
app.use('/api/links', shortLinkRoutes);
app.use('/api/webhooks', webhookRoutes);

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date() });
});

// Return explicit 413 Payload Too Large when request body exceeds limit
app.use((err: { status?: number; statusCode?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413)) {
    res.status(413).json({
      error: 'Payload Too Large',
      limit: PAYLOAD_BYTE_LIMIT,
    });
    return;
  }
  next(err);
});

export { app };
export default app;
