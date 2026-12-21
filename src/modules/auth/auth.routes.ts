import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../core/context';
import { unauthorized } from '../../core/errors';
import { issueSessionToken, requireAuth } from '../../core/middleware/auth';
import { accountAddressSchema } from '../../stellar/address';
import { ChainUnavailableError } from '../../stellar/chain';
import { verifySep53Signature } from '../../stellar/signature';

/**
 * Wallet sign-in (challenge / response):
 *   1. POST /api/auth/challenge { address }            -> { nonce, message, expiresAt }
 *   2. wallet signs `message` with SEP-53 (Freighter signMessage, or keypair.sign(sep53Digest(message)))
 *   3. POST /api/auth/verify { address, nonce, signature } -> { token, expiresAt, address, isAdmin }
 *   4. send `Authorization: Bearer <token>` on protected requests.
 * Each nonce is single-use and expires after 5 minutes.
 */

const challengeSchema = z.object({ address: accountAddressSchema });
const verifySchema = z.object({
  address: accountAddressSchema,
  nonce: z.string().regex(/^[0-9a-f]{32}$/, 'Invalid nonce'),
  signature: z.string().min(64).max(200),
});

export function buildChallengeMessage(address: string, nonce: string, issuedAt: Date, expiresAt: Date) {
  return [
    'StormSale wants you to sign in with your Stellar account:',
    address,
    '',
    'This request will not trigger a transaction or cost any fees.',
    '',
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join('\n');
}

export function authRoutes(ctx: AppContext): Router {
  const router = Router();
  const { db, config } = ctx;

  router.post('/challenge', async (req, res) => {
    const { address } = challengeSchema.parse(req.body);
    const nonce = crypto.randomBytes(16).toString('hex');
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + config.auth.challengeTtlSeconds * 1000);
    const message = buildChallengeMessage(address, nonce, issuedAt, expiresAt);

    await db.authChallenge.create({ data: { nonce, address, message, expiresAt } });
    // Opportunistic cleanup of stale challenges.
    await db.authChallenge.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 60 * 60 * 1000) } } });

    res.status(201).json({ nonce, message, expiresAt: expiresAt.toISOString() });
  });

  router.post('/verify', async (req, res) => {
    const { address, nonce, signature } = verifySchema.parse(req.body);
    const challenge = await db.authChallenge.findUnique({ where: { nonce } });
    if (!challenge || challenge.address !== address || challenge.consumedAt || challenge.expiresAt < new Date()) {
      throw unauthorized('Challenge is invalid, expired or already used');
    }
    if (!verifySep53Signature(address, challenge.message, signature)) {
      throw unauthorized('Signature does not match the challenge for this address');
    }
    // Consume atomically so a nonce can never be redeemed twice, even concurrently.
    const consumed = await db.authChallenge.updateMany({
      where: { nonce, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw unauthorized('Challenge already used');

    await db.user.upsert({ where: { walletAddress: address }, create: { walletAddress: address }, update: {} });
    const { token, expiresAt } = await issueSessionToken(config, address);
    res.json({
      token,
      tokenType: 'Bearer',
      expiresAt: expiresAt.toISOString(),
      address,
      isAdmin: config.auth.adminAddresses.has(address),
    });
  });

  router.get('/me', requireAuth, async (req, res) => {
    const address = req.auth!.address;
    let onChainRole: string | null = null;
    if (ctx.chain.configured) {
      try {
        onChainRole = await ctx.chain.getRole(address);
      } catch (err) {
        if (!(err instanceof ChainUnavailableError)) throw err;
      }
    }
    res.json({ address, isAdmin: req.auth!.isAdmin, onChainRole });
  });

  return router;
}
