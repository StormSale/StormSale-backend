import type { Request, Response, NextFunction } from 'express';
import {
  Registry,
  Counter,
  Histogram,
  Gauge,
  collectDefaultMetrics,
} from 'prom-client';

export interface MetricsRegistryBundle {
  registry: Registry;
  httpRequestsTotal: Counter<'method' | 'route' | 'status_code'>;
  httpRequestDurationSeconds: Histogram<'method' | 'route' | 'status_code'>;
  prismaActiveConnections: Gauge<string>;
}

export function createMetricsBundle(includeDefaultMetrics = false): MetricsRegistryBundle {
  const registry = new Registry();
  if (includeDefaultMetrics) {
    collectDefaultMetrics({ register: registry });
  }

  const httpRequestsTotal = new Counter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests processed',
    labelNames: ['method', 'route', 'status_code'] as const,
    registers: [registry],
  });

  const httpRequestDurationSeconds = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  const prismaActiveConnections = new Gauge({
    name: 'prisma_active_connections',
    help: 'Current number of active Prisma database connections',
    registers: [registry],
  });
  prismaActiveConnections.set(0);

  return {
    registry,
    httpRequestsTotal,
    httpRequestDurationSeconds,
    prismaActiveConnections,
  };
}

export const defaultMetricsBundle = createMetricsBundle(true);

export function isInternalIp(ip?: string): boolean {
  if (!ip) return false;
  const normalized = ip.replace(/^::ffff:/, '').trim();
  if (normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost') {
    return true;
  }
  if (normalized.startsWith('10.') || normalized.startsWith('192.168.')) {
    return true;
  }
  const match172 = /^172\.(\d+)\./.exec(normalized);
  if (match172) {
    const second = Number(match172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function createMetricsMiddleware(bundle: MetricsRegistryBundle = defaultMetricsBundle) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/metrics') {
      next();
      return;
    }

    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationSec = Number(process.hrtime.bigint() - startNs) / 1e9;
      const route =
        (req.route && typeof req.route.path === 'string'
          ? `${req.baseUrl || ''}${req.route.path}`
          : req.path) || 'unknown';
      const labels = {
        method: req.method.toUpperCase(),
        route,
        status_code: String(res.statusCode),
      };
      bundle.httpRequestsTotal.inc(labels);
      bundle.httpRequestDurationSeconds.observe(labels, durationSec);
    });

    next();
  };
}

export function createMetricsHandler(
  bundle: MetricsRegistryBundle = defaultMetricsBundle,
  tokenProvider: () => string | undefined = () => process.env.METRICS_TOKEN,
) {
  return async (req: Request, res: Response): Promise<void> => {
    const expectedToken = tokenProvider()?.trim();
    if (expectedToken) {
      const authHeader = req.headers.authorization;
      if (authHeader !== `Bearer ${expectedToken}`) {
        res.status(401).json({ error: 'Unauthorized metrics access' });
        return;
      }
    } else {
      const forwarded = req.headers['x-forwarded-for'];
      const clientIp =
        typeof forwarded === 'string' && forwarded.trim().length > 0
          ? forwarded.split(',')[0].trim()
          : req.ip || req.socket?.remoteAddress;
      if (!isInternalIp(clientIp)) {
        res.status(403).json({ error: 'Forbidden: metrics restricted to internal network' });
        return;
      }
    }

    res.setHeader('Content-Type', bundle.registry.contentType);
    res.status(200).send(await bundle.registry.metrics());
  };
}

export function setPrismaActiveConnections(
  count: number,
  bundle: MetricsRegistryBundle = defaultMetricsBundle,
): void {
  bundle.prismaActiveConnections.set(Math.max(0, count));
}
