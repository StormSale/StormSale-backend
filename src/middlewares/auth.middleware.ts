import { NextFunction, Request, Response } from 'express';
import { AuthJwtClaims, verifyAuthJwt } from '../services/auth.service';

export interface AuthenticatedRequest extends Request {
  auth?: AuthJwtClaims;
}

export function requireAuthJwt(secret?: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Bearer token required' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const verified = verifyAuthJwt(token, { secret });
    if (!verified.valid || !verified.claims) {
      res.status(401).json({ error: verified.reason || 'Unauthorized' });
      return;
    }

    req.auth = verified.claims;
    next();
  };
}
