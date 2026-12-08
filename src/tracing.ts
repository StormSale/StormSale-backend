import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

export interface SpanAttributes {
  [key: string]: string | number | boolean | undefined;
}

export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 'SERVER' | 'CLIENT' | 'INTERNAL';
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  durationMs: number;
  status: { code: 'OK' | 'ERROR'; message?: string };
  attributes: SpanAttributes;
}

export interface TracingConfig {
  serviceName: string;
  environment: string;
  samplingRate: number;
  otlpEndpoint?: string;
  enabled: boolean;
  onSpanExport?: (spans: TraceSpan[]) => Promise<void> | void;
}

export interface TraceContext {
  traceId: string;
  spanId: string;
  sampled: boolean;
}

const TRACEPARENT_REGEX = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

export function generateTraceId(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generateSpanId(): string {
  return crypto.randomBytes(8).toString('hex');
}

export function parseTraceparent(header?: string): TraceContext | null {
  if (!header) return null;
  const match = TRACEPARENT_REGEX.exec(header.trim());
  if (!match) return null;
  const [, traceId, spanId, flags] = match;
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null;
  const sampled = (parseInt(flags, 16) & 0x01) === 1;
  return { traceId: traceId.toLowerCase(), spanId: spanId.toLowerCase(), sampled };
}

export function formatTraceparent(ctx: TraceContext): string {
  const flags = ctx.sampled ? '01' : '00';
  return `00-${ctx.traceId}-${ctx.spanId}-${flags}`;
}

export function resolveDefaultSamplingRate(env = process.env.NODE_ENV): number {
  const explicit = process.env.OTEL_TRACES_SAMPLER_ARG;
  if (explicit !== undefined && explicit !== '') {
    const parsed = Number(explicit);
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 1) {
      return parsed;
    }
  }
  return env === 'production' ? 0.1 : 1.0;
}

export class TracingManager {
  private config: TracingConfig;
  private buffer: TraceSpan[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly maxBatchSize = 50;

  constructor(overrides: Partial<TracingConfig> = {}) {
    const environment = overrides.environment ?? process.env.NODE_ENV ?? 'development';
    this.config = {
      serviceName: overrides.serviceName ?? process.env.OTEL_SERVICE_NAME ?? 'stormsale-backend',
      environment,
      samplingRate: overrides.samplingRate ?? resolveDefaultSamplingRate(environment),
      otlpEndpoint: overrides.otlpEndpoint ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      enabled: overrides.enabled ?? process.env.OTEL_SDK_DISABLED !== 'true',
      onSpanExport: overrides.onSpanExport,
    };
  }

  getConfig(): Readonly<TracingConfig> {
    return this.config;
  }

  shouldSample(parentSampled?: boolean): boolean {
    if (!this.config.enabled) return false;
    if (parentSampled !== undefined) return parentSampled;
    if (this.config.samplingRate >= 1) return true;
    if (this.config.samplingRate <= 0) return false;
    return Math.random() < this.config.samplingRate;
  }

  startSpan(
    name: string,
    kind: TraceSpan['kind'],
    parent?: TraceContext | null,
    attributes: SpanAttributes = {}
  ): {
    context: TraceContext;
    end: (statusCode?: 'OK' | 'ERROR', errorMessage?: string, extraAttrs?: SpanAttributes) => TraceSpan | null;
  } {
    const sampled = this.shouldSample(parent?.sampled);
    const context: TraceContext = {
      traceId: parent?.traceId ?? generateTraceId(),
      spanId: generateSpanId(),
      sampled,
    };
    const startMs = Date.now();
    const startHr = process.hrtime.bigint();

    return {
      context,
      end: (statusCode = 'OK', errorMessage?: string, extraAttrs: SpanAttributes = {}) => {
        if (!sampled) return null;
        const durationNs = process.hrtime.bigint() - startHr;
        const durationMs = Number(durationNs) / 1_000_000;
        const startNano = BigInt(startMs) * BigInt(1000000);
        const span: TraceSpan = {
          traceId: context.traceId,
          spanId: context.spanId,
          parentSpanId: parent?.spanId,
          name,
          kind,
          startTimeUnixNano: startNano.toString(),
          endTimeUnixNano: (startNano + durationNs).toString(),
          durationMs: Number(durationMs.toFixed(3)),
          status: { code: statusCode, ...(errorMessage ? { message: errorMessage } : {}) },
          attributes: {
            'service.name': this.config.serviceName,
            'deployment.environment': this.config.environment,
            ...attributes,
            ...extraAttrs,
          },
        };
        this.recordSpan(span);
        return span;
      },
    };
  }

  private recordSpan(span: TraceSpan): void {
    this.buffer.push(span);
    if (this.buffer.length >= this.maxBatchSize) {
      void this.flush();
    } else if (!this.flushTimer && this.config.otlpEndpoint) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flush();
      }, 2000);
      this.flushTimer.unref();
    }
  }

  buildOtlpPayload(spans: TraceSpan[]): Record<string, unknown> {
    return {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: this.config.serviceName } },
              { key: 'deployment.environment', value: { stringValue: this.config.environment } },
            ],
          },
          scopeSpans: [
            {
              scope: { name: 'stormsale-otel-tracer', version: '1.0.0' },
              spans: spans.map((s) => ({
                traceId: s.traceId,
                spanId: s.spanId,
                parentSpanId: s.parentSpanId ?? '',
                name: s.name,
                kind: s.kind === 'SERVER' ? 2 : s.kind === 'CLIENT' ? 3 : 1,
                startTimeUnixNano: s.startTimeUnixNano,
                endTimeUnixNano: s.endTimeUnixNano,
                attributes: Object.entries(s.attributes)
                  .filter(([, v]) => v !== undefined)
                  .map(([key, value]) => ({
                    key,
                    value:
                      typeof value === 'number'
                        ? { doubleValue: value }
                        : typeof value === 'boolean'
                          ? { boolValue: value }
                          : { stringValue: String(value) },
                  })),
                status: {
                  code: s.status.code === 'ERROR' ? 2 : 1,
                  message: s.status.message ?? '',
                },
              })),
            },
          ],
        },
      ],
    };
  }

  async flush(): Promise<TraceSpan[]> {
    if (this.buffer.length === 0) return [];
    const batch = this.buffer.splice(0, this.buffer.length);
    if (this.config.onSpanExport) {
      await this.config.onSpanExport(batch);
    } else if (this.config.otlpEndpoint) {
      try {
        const url = this.config.otlpEndpoint.endsWith('/v1/traces')
          ? this.config.otlpEndpoint
          : `${this.config.otlpEndpoint.replace(/\/$/, '')}/v1/traces`;
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.buildOtlpPayload(batch)),
        });
      } catch {
        // Never fail application requests on telemetry export errors
      }
    }
    return batch;
  }

  async shutdown(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }
}

let activeTracer = new TracingManager();

export function initTracing(overrides: Partial<TracingConfig> = {}): TracingManager {
  activeTracer = new TracingManager(overrides);
  return activeTracer;
}

export function getTracer(): TracingManager {
  return activeTracer;
}

export function injectTraceHeaders(
  headers: Record<string, string> = {},
  ctx?: TraceContext | null
): Record<string, string> {
  if (!ctx) return { ...headers };
  return {
    ...headers,
    traceparent: formatTraceparent(ctx),
  };
}

export async function tracePrismaQuery<T>(
  model: string,
  operation: string,
  queryFn: () => Promise<T>,
  parent?: TraceContext | null
): Promise<T> {
  const span = activeTracer.startSpan(`prisma.${model}.${operation}`, 'CLIENT', parent, {
    'db.system': 'postgresql',
    'db.prisma.model': model,
    'db.operation': operation,
  });
  try {
    const result = await queryFn();
    span.end('OK');
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    span.end('ERROR', message);
    throw err;
  }
}

export interface TracedRequest extends Request {
  traceContext?: TraceContext;
}

export function tracingMiddleware(req: TracedRequest, res: Response, next: NextFunction): void {
  const incomingHeader = typeof req.headers.traceparent === 'string' ? req.headers.traceparent : undefined;
  const parentCtx = parseTraceparent(incomingHeader);
  const span = activeTracer.startSpan(`${req.method} ${req.path}`, 'SERVER', parentCtx, {
    'http.method': req.method,
    'http.target': req.originalUrl || req.url,
  });

  req.traceContext = span.context;
  res.setHeader('traceparent', formatTraceparent(span.context));

  res.on('finish', () => {
    const routePath =
      req.route && typeof req.route.path === 'string' ? `${req.baseUrl}${req.route.path}` : req.path;
    const status = res.statusCode >= 500 ? 'ERROR' : 'OK';
    span.end(status, status === 'ERROR' ? `HTTP ${res.statusCode}` : undefined, {
      'http.route': routePath,
      'http.status_code': res.statusCode,
    });
  });

  next();
}
