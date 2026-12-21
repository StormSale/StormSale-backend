import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import type { AppConfig } from '../../config/env';
import { forbidden, unauthorized } from '../errors';

const ISSUER = 'stormsale-backend';
const AUDIENCE = 'stormsale-api';

export async function issueSessionToken(config: AppConfig, address: string) {
  const expiresAt = new Date(Date.now() + config.auth.jwtTtlSeconds * 1000);
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(address)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(config.auth.jwtSecret);
  return { token, expiresAt };
}

/**
 * Reads an optional `Authorization: Bearer <token>` header. An invalid or
 * expired token is rejected (401) rather than silently treated as anonymous.
 */
export function authenticate(config: AppConfig): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header) return next();
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return next(unauthorized('Malformed Authorization header'));
    try {
      const { payload } = await jwtVerify(match[1], config.auth.jwtSecret, {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ['HS256'],
      });
      const address = String(payload.sub ?? '');
      // Admin status is evaluated per request, so removing an address from
      // ADMIN_ADDRESSES takes effect immediately for existing tokens.
      req.auth = { address, isAdmin: config.auth.adminAddresses.has(address) };
      next();
    } catch {
      next(unauthorized('Invalid or expired session token'));
    }
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  next();
};

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  if (!req.auth.isAdmin) return next(forbidden('Platform admin only'));
  next();
};

/** Returns the authenticated wallet or throws 401 (for use inside handlers). */
export function currentAddress(req: Request): string {
  if (!req.auth) throw unauthorized();
  return req.auth.address;
}
