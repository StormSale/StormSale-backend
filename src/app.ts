import express from 'express';
import cors, { CorsOptions } from 'cors';
import helmet from 'helmet';
import userRoutes from './routes/user.routes';
import campaignRoutes from './routes/campaign.routes';
import organizationRoutes from './routes/organization.routes';
import referralRoutes from './routes/referral.routes';
import fraudRoutes from './routes/fraud.routes';
import shortLinkRoutes from './routes/shortlink.routes';
import webhookRoutes from './routes/webhook.routes';

const app = express();

app.disable('x-powered-by');
app.use(helmet());

const ALLOWED_ORIGIN_PATTERNS: RegExp[] = [
  /^https?:\/\/stormsale\.io(?::\d+)?$/i,
  /^https?:\/\/[a-z0-9-]+\.stormsale\.io(?::\d+)?$/i,
  /^https?:\/\/localhost:3000$/i,
];

export function isAllowedOrigin(origin: string): boolean {
  return ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
}

export const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    if (!origin || isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin ${origin} not allowed by CORS`));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json());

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

export { app };
export default app;
