import crypto from 'crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { AppContext } from '../../core/context';
import { badRequest, conflict, unauthorized } from '../../core/errors';
import { verifySep53Signature } from '../../stellar/signature';

/**
 * Passkey (WebAuthn) sign-in.
 *
 * The frontend's account is a Stellar keypair derived from a 12-word passphrase
 * and unlocked on the device with a passkey. The backend verifies the same
 * passkey ceremony the user already performs, so signing in to the API costs
 * no extra prompt:
 *
 *  Enrollment (new account, passphrase recovery, or a new device):
 *    1. POST /api/auth/passkey/register/options { address }
 *         -> WebAuthn creation options + `ownershipMessage`
 *    2. browser: navigator.credentials.create(options)  (the one biometric prompt)
 *       browser: keypair.sign(sep53Digest(ownershipMessage)) (silent: the derived key is in memory)
 *    3. POST /api/auth/passkey/register/verify { address, response, ownershipSignature }
 *         -> session token
 *    The ownership signature stops anyone from enrolling a passkey for an
 *    account they do not control.
 *
 *  Sign-in (returning user):
 *    1. POST /api/auth/passkey/login/options { address? } -> WebAuthn request options
 *    2. browser: navigator.credentials.get(options)  (the one biometric prompt)
 *    3. POST /api/auth/passkey/login/verify { response } -> session token
 *
 * Challenges are single-use, expire after 5 minutes, and are consumed atomically.
 */

export const PASSKEY_NOT_REGISTERED = 'PASSKEY_NOT_REGISTERED';
const SUPPORTED_ALGORITHMS = [-7, -257]; // ES256, RS256 (matches the frontend)
const TRANSPORTS = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

export function buildOwnershipMessage(address: string, challenge: string, issuedAt: Date, expiresAt: Date) {
  return [
    'StormSale: link this device passkey to your Stellar account',
    address,
    '',
    'This does not create a transaction or cost any fees.',
    '',
    `Challenge: ${challenge}`,
    `Issued At: ${issuedAt.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join('\n');
}

/** Reads the challenge the browser signed, from clientDataJSON (base64url JSON). */
export function challengeFromClientData(clientDataJSON: unknown): string {
  if (typeof clientDataJSON !== 'string' || clientDataJSON.length > 4096) {
    throw badRequest('Invalid passkey response');
  }
  try {
    const parsed = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
    if (typeof parsed?.challenge === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(parsed.challenge)) {
      return parsed.challenge;
    }
  } catch {
    // fall through
  }
  throw badRequest('Invalid passkey response');
}

function parseTransports(value: string): AuthenticatorTransport[] {
  return value
    .split(',')
    .filter((t) => TRANSPORTS.has(t)) as AuthenticatorTransport[];
}

export class PasskeyService {
  constructor(private readonly ctx: AppContext) {}

  private get rp() {
    return this.ctx.config.webauthn;
  }

  private challengeExpiry() {
    return new Date(Date.now() + this.ctx.config.auth.challengeTtlSeconds * 1000);
  }

  private async cleanupExpired() {
    await this.ctx.db.authChallenge.deleteMany({
      where: { expiresAt: { lt: new Date(Date.now() - 60 * 60 * 1000) } },
    });
  }

  /** Loads a live challenge for `purpose`, or throws 401. */
  private async loadChallenge(challenge: string, purpose: 'register' | 'login') {
    const record = await this.ctx.db.authChallenge.findUnique({ where: { challenge } });
    if (!record || record.purpose !== purpose || record.consumedAt || record.expiresAt < new Date()) {
      throw unauthorized('Passkey challenge is invalid, expired or already used');
    }
    return record;
  }

  /** Marks a challenge used; only one concurrent caller can win. */
  private async consumeChallenge(challenge: string) {
    const consumed = await this.ctx.db.authChallenge.updateMany({
      where: { challenge, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw unauthorized('Passkey challenge already used');
  }

  async registrationOptions(address: string, userName?: string) {
    const existing = await this.ctx.db.passkeyCredential.findMany({
      where: { address, revokedAt: null },
      select: { id: true, transports: true },
    });
    const userID = crypto.randomBytes(16);
    const options = await generateRegistrationOptions({
      rpName: this.rp.rpName,
      rpID: this.rp.rpId,
      userName: userName?.trim() || address,
      userDisplayName: userName?.trim() || `StormSale ${address.slice(0, 4)}…${address.slice(-4)}`,
      userID,
      attestationType: 'none',
      timeout: 60_000,
      supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: parseTransports(c.transports) })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });

    const issuedAt = new Date();
    const expiresAt = this.challengeExpiry();
    await this.ctx.db.authChallenge.create({
      data: {
        challenge: options.challenge,
        purpose: 'register',
        address,
        userHandle: userID.toString('base64url'),
        expiresAt,
        createdAt: issuedAt,
      },
    });
    await this.cleanupExpired();

    return {
      options,
      ownershipMessage: buildOwnershipMessage(address, options.challenge, issuedAt, expiresAt),
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verifyRegistration(input: {
    address: string;
    response: RegistrationResponseJSON;
    ownershipSignature: string;
    label?: string;
  }) {
    const challenge = challengeFromClientData(input.response?.response?.clientDataJSON);
    const record = await this.loadChallenge(challenge, 'register');
    if (record.address !== input.address) {
      throw unauthorized('Passkey challenge was issued for a different account');
    }

    const message = buildOwnershipMessage(input.address, challenge, record.createdAt, record.expiresAt);
    if (!verifySep53Signature(input.address, message, input.ownershipSignature)) {
      throw unauthorized('Ownership signature does not match this Stellar account');
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: input.response,
        expectedChallenge: challenge,
        expectedOrigin: this.rp.origins,
        expectedRPID: this.rp.rpId,
        requireUserVerification: true,
        supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
      });
    } catch (err) {
      throw unauthorized(`Passkey registration could not be verified: ${(err as Error).message}`);
    }
    if (!verification.verified) throw unauthorized('Passkey registration could not be verified');

    await this.consumeChallenge(challenge);

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const clash = await this.ctx.db.passkeyCredential.findUnique({ where: { id: credential.id } });
    if (clash) throw conflict('This passkey is already registered');

    const saved = await this.ctx.db.passkeyCredential.create({
      data: {
        id: credential.id,
        address: input.address,
        publicKey: Buffer.from(credential.publicKey),
        counter: BigInt(credential.counter),
        transports: (credential.transports ?? []).filter((t) => TRANSPORTS.has(t)).join(','),
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        userHandle: record.userHandle ?? '',
        label: input.label?.trim() || null,
        lastUsedAt: new Date(),
      },
    });
    await this.ctx.db.user.upsert({
      where: { walletAddress: input.address },
      create: { walletAddress: input.address },
      update: {},
    });
    return saved;
  }

  async authenticationOptions(address?: string) {
    const allow = address
      ? await this.ctx.db.passkeyCredential.findMany({
          where: { address, revokedAt: null },
          select: { id: true, transports: true },
        })
      : [];
    const options = await generateAuthenticationOptions({
      rpID: this.rp.rpId,
      timeout: 60_000,
      userVerification: 'required',
      allowCredentials: allow.map((c) => ({ id: c.id, transports: parseTransports(c.transports) })),
    });
    await this.ctx.db.authChallenge.create({
      data: { challenge: options.challenge, purpose: 'login', expiresAt: this.challengeExpiry() },
    });
    await this.cleanupExpired();
    return { options };
  }

  async verifyAuthentication(response: AuthenticationResponseJSON) {
    const challenge = challengeFromClientData(response?.response?.clientDataJSON);
    await this.loadChallenge(challenge, 'login');

    const credentialId = typeof response?.id === 'string' ? response.id : '';
    const stored = credentialId
      ? await this.ctx.db.passkeyCredential.findUnique({ where: { id: credentialId } })
      : null;
    if (!stored || stored.revokedAt) {
      throw unauthorized(
        'This passkey is not linked to a StormSale account yet. Link it once to continue.',
        PASSKEY_NOT_REGISTERED,
      );
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.rp.origins,
        expectedRPID: this.rp.rpId,
        requireUserVerification: true,
        credential: {
          id: stored.id,
          publicKey: new Uint8Array(stored.publicKey),
          counter: Number(stored.counter),
          transports: parseTransports(stored.transports),
        },
      });
    } catch (err) {
      throw unauthorized(`Passkey sign-in could not be verified: ${(err as Error).message}`);
    }
    if (!verification.verified) throw unauthorized('Passkey sign-in could not be verified');

    await this.consumeChallenge(challenge);

    const { newCounter, credentialBackedUp, credentialDeviceType } = verification.authenticationInfo;
    await this.ctx.db.passkeyCredential.update({
      where: { id: stored.id },
      data: {
        counter: BigInt(newCounter),
        backedUp: credentialBackedUp,
        deviceType: credentialDeviceType,
        lastUsedAt: new Date(),
      },
    });
    await this.ctx.db.user.upsert({
      where: { walletAddress: stored.address },
      create: { walletAddress: stored.address },
      update: {},
    });
    return stored;
  }
}
