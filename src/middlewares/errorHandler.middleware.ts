import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

interface HttpLikeError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
  expose?: boolean;
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const headerReqId = req.headers['x-request-id'];
  const requestId =
    typeof headerReqId === 'string' && headerReqId.trim().length > 0
      ? headerReqId.trim().slice(0, 128)
      : crypto.randomUUID();

  res.setHeader('X-Request-Id', requestId);

  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation Error',
      requestId,
      issues: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
        code: issue.code,
      })),
    });
    return;
  }

  const httpErr = err as HttpLikeError | undefined;
  const status = Number(httpErr?.statusCode || httpErr?.status || 500);

  // Log full error stack internally with requestId for operator diagnostics
  console.error(`[errorHandler] requestId=${requestId} status=${status}`, err);

  if (status === 413 || httpErr?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'Payload Too Large',
      requestId,
    });
    return;
  }

  if (status >= 400 && status < 500 && httpErr?.expose) {
    res.status(status).json({
      error: httpErr.message || 'Bad Request',
      requestId,
    });
    return;
  }

  // Mask all 5xx, Prisma, PostgreSQL, and unexposed internal errors
  res.status(500).json({
    error: 'Internal Server Error',
    requestId,
  });
}
