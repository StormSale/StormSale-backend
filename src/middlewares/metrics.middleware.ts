import { NextFunction, Request, Response } from 'express';

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

interface HistogramEntry {
  buckets: number[];
  sum: number;
  count: number;
}

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function formatLabels(labels: Record<string, string>): string {
  const parts = Object.entries(labels).map(([k, v]) => `${k}="${escapeLabelValue(v)}"`);
  return `{${parts.join(',')}}`;
}

export class MetricsRegistry {
  private readonly requestCounts = new Map<string, { labels: Record<string, string>; value: number }>();
  private readonly requestDurations = new Map<string, { labels: Record<string, string>; hist: HistogramEntry }>();
  private prismaActiveConnections = 0;

  recordRequest(method: string, route: string, statusCode: number, durationSeconds: number): void {
    const normalizedMethod = method.toUpperCase();
    const status = String(statusCode);

    const countKey = `${normalizedMethod}|${route}|${status}`;
    const existingCount = this.requestCounts.get(countKey);
    if (existingCount) {
      existingCount.value += 1;
    } else {
      this.requestCounts.set(countKey, {
        labels: { method: normalizedMethod, route, status_code: status },
        value: 1,
      });
    }

    const histKey = `${normalizedMethod}|${route}`;
    let histWrapper = this.requestDurations.get(histKey);
    if (!histWrapper) {
      histWrapper = {
        labels: { method: normalizedMethod, route },
        hist: {
          buckets: new Array<number>(LATENCY_BUCKETS.length).fill(0),
          sum: 0,
          count: 0,
        },
      };
      this.requestDurations.set(histKey, histWrapper);
    }

    histWrapper.hist.count += 1;
    histWrapper.hist.sum += durationSeconds;
    for (let i = 0; i < LATENCY_BUCKETS.length; i++) {
      if (durationSeconds <= LATENCY_BUCKETS[i]) {
        histWrapper.hist.buckets[i] += 1;
      }
    }
  }

  setPrismaActiveConnections(count: number): void {
    this.prismaActiveConnections = Math.max(0, Math.floor(count));
  }

  getPrismaActiveConnections(): number {
    return this.prismaActiveConnections;
  }

  reset(): void {
    this.requestCounts.clear();
    this.requestDurations.clear();
    this.prismaActiveConnections = 0;
  }

  renderPrometheus(): string {
    const lines: string[] = [];

    lines.push('# HELP http_requests_total Total number of HTTP requests processed');
    lines.push('# TYPE http_requests_total counter');
    for (const entry of this.requestCounts.values()) {
      lines.push(`http_requests_total${formatLabels(entry.labels)} ${entry.value}`);
    }

    lines.push('# HELP http_request_duration_seconds HTTP request duration in seconds');
    lines.push('# TYPE http_request_duration_seconds histogram');
    for (const { labels, hist } of this.requestDurations.values()) {
      for (let i = 0; i < LATENCY_BUCKETS.length; i++) {
        lines.push(
          `http_request_duration_seconds_bucket${formatLabels({ ...labels, le: String(LATENCY_BUCKETS[i]) })} ${hist.buckets[i]}`
        );
      }
      lines.push(
        `http_request_duration_seconds_bucket${formatLabels({ ...labels, le: '+Inf' })} ${hist.count}`
      );
      lines.push(`http_request_duration_seconds_sum${formatLabels(labels)} ${hist.sum.toFixed(6)}`);
      lines.push(`http_request_duration_seconds_count${formatLabels(labels)} ${hist.count}`);
    }

    lines.push('# HELP prisma_active_connections Current number of active Prisma database connections');
    lines.push('# TYPE prisma_active_connections gauge');
    lines.push(`prisma_active_connections ${this.prismaActiveConnections}`);

    return `${lines.join('\n')}\n`;
  }
}

export const defaultMetricsRegistry = new MetricsRegistry();

export function createMetricsMiddleware(registry: MetricsRegistry = defaultMetricsRegistry) {
  return function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (req.path === '/metrics') {
      next();
      return;
    }

    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationSeconds = Number(process.hrtime.bigint() - startNs) / 1e9;
      const routePath =
        (req.route && typeof req.route.path === 'string'
          ? `${req.baseUrl || ''}${req.route.path}`
          : req.path) || '/';
      registry.recordRequest(req.method, routePath, res.statusCode, durationSeconds);
    });

    next();
  };
}

function isInternalAddress(ip?: string): boolean {
  if (!ip) return false;
  const cleaned = ip.replace(/^::ffff:/, '');
  return (
    cleaned === '127.0.0.1' ||
    cleaned === '::1' ||
    cleaned.startsWith('10.') ||
    cleaned.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(cleaned)
  );
}

export function createMetricsHandler(
  registry: MetricsRegistry = defaultMetricsRegistry,
  getBearerToken: () => string | undefined = () => process.env.METRICS_BEARER_TOKEN
) {
  return function metricsHandler(req: Request, res: Response): void {
    const expectedToken = getBearerToken()?.trim();
    if (expectedToken) {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${expectedToken}`) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    } else if (!isInternalAddress(req.ip || req.socket?.remoteAddress)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    res.setHeader('Content-Type', PROMETHEUS_CONTENT_TYPE);
    res.status(200).send(registry.renderPrometheus());
  };
}

export const metricsMiddleware = createMetricsMiddleware(defaultMetricsRegistry);
export const metricsHandler = createMetricsHandler(defaultMetricsRegistry);
