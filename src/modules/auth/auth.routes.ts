import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { notFound } from '../../core/errors';
import { issueSessionToken, requireAuth, resolveIsAdmin } from '../../core/middleware/auth';
import { param } from '../../core/http';
import { accountAddressSchema } from '../../stellar/address';
import { ChainUnavailableError } from '../../stellar/chain';
import { PasskeyService } from './passkey.service';

/**
 * Passkey sign-in. See passkey.service.ts for the full flow.
 *
 *   POST   /api/auth/passkey/register/options   { address, userName? }
 *   POST   /api/auth/passkey/register/verify    { address, response, ownershipSignature, label? }
 *   POST   /api/auth/passkey/login/options      { address? }
 *   POST   /api/auth/passkey/login/verify       { response }
 *   GET    /api/auth/me
 *   GET    /api/auth/passkeys                   (your linked devices)
 *   DELETE /api/auth/passkeys/:id               (revoke a device; ends its sessions)
 *
 * Verify endpoints return { token, tokenType, expiresAt, address, isAdmin, credentialId }.
 * Send `Authorization: Bearer <token>` on protected requests.
 */

// The browser's PublicKeyCredential JSON is validated cryptographically by
// @simplewebauthn/server; here we only bound its shape and size.
const b64url = z.string().regex(/^[A-Za-z0-9_-]*={0,2}$/).max(16_384);
const registrationResponseSchema = z.object({
  id: b64url.min(1),
  rawId: b64url.min(1),
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: b64url.min(1),
    attestationObject: b64url.min(1),
    transports: z.array(z.string().max(32)).max(10).optional(),
    authenticatorData: b64url.optional(),
    publicKey: b64url.optional(),
    publicKeyAlgorithm: z.number().optional(),
  }),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});
const authenticationResponseSchema = z.object({
  id: b64url.min(1),
  rawId: b64url.min(1),
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: b64url.min(1),
    authenticatorData: b64url.min(1),
    signature: b64url.min(1),
    userHandle: b64url.optional(),
  }),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
});

const registerOptionsSchema = z.object({
  address: accountAddressSchema,
  userName: z.string().trim().max(64).optional(),
});
const registerVerifySchema = z.object({
  address: accountAddressSchema,
  response: registrationResponseSchema,
  ownershipSignature: z.string().min(64).max(200),
  label: z.string().trim().max(64).optional(),
});
const loginOptionsSchema = z.object({ address: accountAddressSchema.optional() }).default({});
const loginVerifySchema = z.object({ response: authenticationResponseSchema });

export function authRoutes(ctx: AppContext): Router {
  const router = Router();
  const passkeys = new PasskeyService(ctx);

  const session = async (address: string, credentialId: string) => {
    const { token, expiresAt } = await issueSessionToken(ctx.config, address, credentialId);
    return {
      token,
      tokenType: 'Bearer',
      expiresAt: expiresAt.toISOString(),
      address,
      credentialId,
      isAdmin: await resolveIsAdmin(ctx, address),
    };
  };

  router.post('/passkey/register/options', async (req, res) => {
    const { address, userName } = registerOptionsSchema.parse(req.body);
    res.status(201).json(await passkeys.registrationOptions(address, userName));
  });

  router.post('/passkey/register/verify', async (req, res) => {
    const input = registerVerifySchema.parse(req.body);
    const credential = await passkeys.verifyRegistration(input);
    res.status(201).json(await session(credential.address, credential.id));
  });

  router.post('/passkey/login/options', async (req, res) => {
    const { address } = loginOptionsSchema.parse(req.body ?? {});
    res.status(201).json(await passkeys.authenticationOptions(address));
  });

  router.post('/passkey/login/verify', async (req, res) => {
    const { response } = loginVerifySchema.parse(req.body);
    const credential = await passkeys.verifyAuthentication(response);
    res.json(await session(credential.address, credential.id));
  });

  router.get('/me', requireAuth, async (req, res) => {
    const { address, isAdmin, credentialId } = req.auth!;
    let onChainRole: string | null = null;
    if (ctx.chain.configured) {
      try {
        onChainRole = await ctx.chain.getRole(address);
      } catch (err) {
        if (!(err instanceof ChainUnavailableError)) throw err;
      }
    }
    res.json({ address, isAdmin, onChainRole, credentialId });
  });

  router.get('/passkeys', requireAuth, async (req, res) => {
    const rows = await ctx.db.passkeyCredential.findMany({
      where: { address: req.auth!.address, revokedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    res.json(
      rows.map((row) => ({
        id: row.id,
        label: row.label,
        deviceType: row.deviceType,
        backedUp: row.backedUp,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        current: row.id === req.auth!.credentialId,
      })),
    );
  });

  router.delete('/passkeys/:id', requireAuth, async (req, res) => {
    const id = param(b64url.min(1), req.params.id, 'id');
    const revoked = await ctx.db.passkeyCredential.updateMany({
      where: { id, address: req.auth!.address, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count !== 1) throw notFound('Passkey not found');
    res.status(204).end();
  });

  return router;
}
