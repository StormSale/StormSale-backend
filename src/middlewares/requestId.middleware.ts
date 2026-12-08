import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { requestContextStorage } from '../utils/logger';

export interface RequestWithId extends Request {
  requestId?: string;
}

export function requestIdMiddleware(
  req: RequestWithId,
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && incoming.trim().length > 0
      ? incoming.trim().slice(0, 128)
      : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('x-request-id', requestId);

  requestContextStorage.run({ requestId }, () => {
    next();
  });
}
