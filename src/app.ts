import express, { NextFunction, Request, Response } from 'express';
import cors, { CorsOptions } from 'cors';
import helmet from 'helmet';
import userRoutes from './routes/user.routes';
import campaignRoutes from './routes/campaign.routes';
import organizationRoutes from './routes/organization.routes';
import referralRoutes from './routes/referral.routes';
import fraudRoutes from './routes/fraud.routes';
import shortLinkRoutes from './routes/shortlink.routes';
import webhookRoutes from './routes/webhook.routes';

const ALLOWED_ORIGIN_PATTERNS: RegExp[] = [
  /^https:\/\/stormsale\.io$/i,
  /^https:\/\/[a-z0-9-]+\.stormsale\.io$/i,
  /^http:\/\/localhost:3000$/i,
];

export function isAllowedOrigin(origin: string): boolean {
  return ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin));
}

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    if (!origin || isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }
    const err = Object.assign(new Error('Origin not allowed by CORS'), { status: 403 });
    callback(err);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  credentials: true,
};

const app = express();

app.disable('x-powered-by');
app.use(helmet());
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


app.use((err: { status?: number; message?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (err && err.status === 403 && err.message === 'Origin not allowed by CORS') {
    res.status(403).json({ error: 'Forbidden', message: 'Cross-origin request denied.' });
    return;
  }
  next(err);
});

export { app };
export default app;
