import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues });
    return;
  }

  const requestId = crypto.randomUUID();
  console.error(`[ErrorHandler] requestId=${requestId}`, err);

  res.status(500).json({
    error: 'Internal Server Error',
    requestId,
  });
}
