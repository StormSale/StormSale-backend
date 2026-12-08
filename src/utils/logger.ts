import { AsyncLocalStorage } from 'async_hooks';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const PII_FIELD_PATTERN = /(email|phone|password|secret|token|authorization|cookie|ssn|ipAddress|rawIp)/i;

export interface LogContext {
  requestId?: string;
}

export const requestContextStorage = new AsyncLocalStorage<LogContext>();

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  requestId: string;
  meta?: Record<string, unknown>;
  error?: {
    name: string;
    message: string;
    stack?: string[];
  };
}

export interface LoggerOptions {
  level?: LogLevel;
  format?: 'json' | 'pretty';
  write?: (line: string, level: LogLevel) => void;
}

export function parseLogLevel(raw?: string): LogLevel {
  const normalized = (raw ?? 'info').trim().toLowerCase();
  if (normalized === 'debug' || normalized === 'info' || normalized === 'warn' || normalized === 'error') {
    return normalized;
  }
  return 'info';
}

export function sanitizeMeta(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PII_FIELD_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeMeta(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function formatError(err: unknown): StructuredLogEntry['error'] {
  if (err instanceof Error) {
    const stackLines = err.stack
      ? err.stack
          .split('\n')
          .slice(0, 8)
          .map((line) => line.trim())
      : undefined;
    return {
      name: err.name,
      message: err.message,
      stack: stackLines,
    };
  }
  return {
    name: 'UnknownError',
    message: typeof err === 'string' ? err : 'Non-Error exception',
  };
}

export class StructuredLogger {
  private level: LogLevel;
  private format: 'json' | 'pretty';
  private readonly writeFn: (line: string, level: LogLevel) => void;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? parseLogLevel(process.env.LOG_LEVEL);
    this.format =
      options.format ?? (process.env.NODE_ENV === 'development' ? 'pretty' : 'json');
    this.writeFn =
      options.write ??
      ((line: string, level: LogLevel) => {
        if (level === 'error' || level === 'warn') {
          process.stderr.write(`${line}\n`);
        } else {
          process.stdout.write(`${line}\n`);
        }
      });
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  private emit(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    err?: unknown,
  ): StructuredLogEntry | null {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[this.level]) {
      return null;
    }

    const ctx = requestContextStorage.getStore();
    const requestId =
      (typeof meta?.requestId === 'string' && meta.requestId) ||
      ctx?.requestId ||
      'system';

    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      requestId,
    };

    if (meta) {
      const cleaned = { ...meta };
      delete cleaned.requestId;
      if (Object.keys(cleaned).length > 0) {
        entry.meta = sanitizeMeta(cleaned) as Record<string, unknown>;
      }
    }

    if (err !== undefined) {
      entry.error = formatError(err);
    }

    const line =
      this.format === 'pretty'
        ? `[${entry.timestamp}] ${entry.level.toUpperCase()} (${entry.requestId}): ${entry.message}${
            entry.meta ? ` ${JSON.stringify(entry.meta)}` : ''
          }${entry.error ? ` | ${entry.error.name}: ${entry.error.message}` : ''}`
        : JSON.stringify(entry);

    this.writeFn(line, level);
    return entry;
  }

  debug(message: string, meta?: Record<string, unknown>): StructuredLogEntry | null {
    return this.emit('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): StructuredLogEntry | null {
    return this.emit('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): StructuredLogEntry | null {
    return this.emit('warn', message, meta);
  }

  error(
    message: string,
    err?: unknown,
    meta?: Record<string, unknown>,
  ): StructuredLogEntry | null {
    return this.emit('error', message, meta, err);
  }
}

export const logger = new StructuredLogger();
