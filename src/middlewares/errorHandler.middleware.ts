import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export interface HttpError extends Error {
  status?: number;
  statusCode?: number;
  code?: string;
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const headerReqId = req.headers['x-request-id'];
  const requestId =
    typeof headerReqId === 'string' && headerReqId.trim().length > 0
      ? headerReqId.trim()
      : crypto.randomUUID();

  res.setHeader('x-request-id', requestId);

  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation Error',
      requestId,
      issues: err.issues.map((issue) => ({
        path: issue.path,
        message: issue.message,
        code: issue.code,
      })),
    });
    return;
  }

  const httpErr = err as HttpError | undefined;
  const status = httpErr?.statusCode ?? httpErr?.status;

  // Preserve explicit 4xx client errors (non-database) while masking all 5xx / DB / Prisma internals
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({
      error: httpErr?.message || 'Bad Request',
      requestId,
    });
    return;
  }

  // Log full stack internally with requestId; never leak DB/Prisma/stack details to clients
  console.error(
    JSON.stringify({
      level: 'error',
      requestId,
      method: req.method,
      path: req.originalUrl || req.url,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    }),
  );

  res.status(500).json({
    error: 'Internal Server Error',
    requestId,
  });
}
