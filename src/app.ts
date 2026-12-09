import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import userRoutes from './routes/user.routes';
import campaignRoutes from './routes/campaign.routes';
import organizationRoutes from './routes/organization.routes';
import referralRoutes from './routes/referral.routes';
import fraudRoutes from './routes/fraud.routes';
import shortLinkRoutes from './routes/shortlink.routes';
import webhookRoutes from './routes/webhook.routes';

const app = express();

export const JSON_BODY_LIMIT = '100kb';

app.use(cors());
app.use(express.json({ limit: JSON_BODY_LIMIT }));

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

interface BodyParserError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
}

// Reject oversized JSON payloads with HTTP 413 Payload Too Large
app.use((err: BodyParserError, _req: Request, res: Response, next: NextFunction) => {
  if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
    res.status(413).json({ error: 'Payload Too Large' });
    return;
  }
  next(err);
});

export { app };
export default app;
