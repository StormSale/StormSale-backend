import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import type { AppConfig } from '../../config/env';
import type { AppContext } from '../context';
import { forbidden, unauthorized } from '../errors';

const ISSUER = 'stormsale-backend';
const AUDIENCE = 'stormsale-api';

/**
 * Issues a session for `address`, bound to the passkey credential that proved it.
 * Revoking that passkey ends the session on its next request.
 */
export async function issueSessionToken(config: AppConfig, address: string, credentialId: string) {
  const expiresAt = new Date(Date.now() + config.auth.jwtTtlSeconds * 1000);
  const token = await new SignJWT({ cid: credentialId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(address)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(config.auth.jwtSecret);
  return { token, expiresAt };
}

/** Platform admin = listed in ADMIN_ADDRESSES, or holds the contract's on-chain Admin role. */
export async function resolveIsAdmin(ctx: AppContext, address: string): Promise<boolean> {
  if (ctx.config.auth.adminAddresses.has(address)) return true;
  return ctx.adminRoles.isAdmin(address);
}

/**
 * Reads an optional `Authorization: Bearer <token>` header. An invalid or
 * expired token, or one whose passkey was revoked, is rejected (401) rather
 * than silently treated as anonymous.
 */
export function authenticate(ctx: AppContext): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header) return next();
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return next(unauthorized('Malformed Authorization header'));

    let address: string;
    let credentialId: string;
    try {
      const { payload } = await jwtVerify(match[1], ctx.config.auth.jwtSecret, {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ['HS256'],
      });
      address = String(payload.sub ?? '');
      credentialId = typeof payload.cid === 'string' ? payload.cid : '';
    } catch {
      return next(unauthorized('Invalid or expired session token'));
    }
    if (!address || !credentialId) return next(unauthorized('Invalid or expired session token'));

    try {
      const credential = await ctx.db.passkeyCredential.findUnique({
        where: { id: credentialId },
        select: { address: true, revokedAt: true },
      });
      if (!credential || credential.revokedAt || credential.address !== address) {
        return next(unauthorized('This sign-in was revoked. Sign in with your passkey again.'));
      }
      // Evaluated per request (cached briefly for the on-chain lookup), so
      // removing an admin takes effect without waiting for tokens to expire.
      req.auth = { address, credentialId, isAdmin: await resolveIsAdmin(ctx, address) };
      next();
    } catch (err) {
      next(err);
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

/** Returns the authenticated account or throws 401 (for use inside handlers). */
export function currentAddress(req: Request): string {
  if (!req.auth) throw unauthorized();
  return req.auth.address;
}
