import { AsyncLocalStorage } from 'async_hooks';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const PII_KEY_PATTERN = /(email|phone|password|secret|token|authorization|cookie|ssn|card|privatekey|mnemonic)/i;
const EMAIL_VALUE_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export interface RequestLogContext {
  requestId: string;
}

export const requestContextStorage = new AsyncLocalStorage<RequestLogContext>();

export interface LogEntry {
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
  environment?: string;
  sink?: (line: string, level: LogLevel) => void;
}

export function parseLogLevel(raw?: string): LogLevel {
  const normalized = (raw || 'info').trim().toLowerCase();
  if (normalized === 'debug' || normalized === 'info' || normalized === 'warn' || normalized === 'error') {
    return normalized;
  }
  return 'info';
}

export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[Truncated]';
  if (typeof value === 'string') {
    return value.replace(EMAIL_VALUE_PATTERN, '[REDACTED_EMAIL]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PII_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function formatError(err: Error): LogEntry['error'] {
  const cleanMessage = err.message.replace(EMAIL_VALUE_PATTERN, '[REDACTED_EMAIL]');
  const stackLines = err.stack
    ? err.stack
        .split('\n')
        .map((line) => line.trim().replace(EMAIL_VALUE_PATTERN, '[REDACTED_EMAIL]'))
        .filter(Boolean)
    : undefined;
  return {
    name: err.name,
    message: cleanMessage,
    ...(stackLines ? { stack: stackLines } : {}),
  };
}

export class StructuredLogger {
  private level: LogLevel;
  private readonly environment: string;
  private readonly sink: (line: string, level: LogLevel) => void;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? parseLogLevel(process.env.LOG_LEVEL);
    this.environment = options.environment ?? process.env.NODE_ENV ?? 'production';
    this.sink =
      options.sink ??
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

  private shouldLog(level: LogLevel): boolean {
    return LOG_LEVEL_WEIGHT[level] >= LOG_LEVEL_WEIGHT[this.level];
  }

  log(level: LogLevel, message: string, meta?: Record<string, unknown>, err?: Error): LogEntry | null {
    if (!this.shouldLog(level)) {
      return null;
    }

    const ctx = requestContextStorage.getStore();
    const requestId =
      (typeof meta?.requestId === 'string' && meta.requestId.trim()) ||
      ctx?.requestId ||
      'no-request-id';

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message: message.replace(EMAIL_VALUE_PATTERN, '[REDACTED_EMAIL]'),
      requestId,
    };

    if (meta && Object.keys(meta).length > 0) {
      entry.meta = sanitizeValue(meta) as Record<string, unknown>;
    }
    if (err) {
      entry.error = formatError(err);
    }

    const isDev = this.environment === 'development';
    const serialized = isDev
      ? `[${entry.timestamp}] ${entry.level.toUpperCase()} (${entry.requestId}) ${entry.message}${
          entry.meta ? ` ${JSON.stringify(entry.meta)}` : ''
        }${entry.error ? ` | ${entry.error.name}: ${entry.error.message}` : ''}`
      : JSON.stringify(entry);

    this.sink(serialized, level);
    return entry;
  }

  debug(message: string, meta?: Record<string, unknown>): LogEntry | null {
    return this.log('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): LogEntry | null {
    return this.log('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): LogEntry | null {
    return this.log('warn', message, meta);
  }

  error(message: string, err?: Error, meta?: Record<string, unknown>): LogEntry | null {
    return this.log('error', message, meta, err);
  }
}

export const logger = new StructuredLogger();
