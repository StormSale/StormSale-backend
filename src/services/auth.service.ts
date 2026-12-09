import crypto from 'crypto';
import { OrgRole } from '@prisma/client';
import { prisma } from '../config/prisma';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const STELLAR_ACCOUNT_VERSION_BYTE = 6 << 3;

export const DEFAULT_NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';
export const DEFAULT_HOME_DOMAIN = process.env.SEP10_HOME_DOMAIN || 'stormsale.io';
export const CHALLENGE_TTL_SECONDS = 300;
export const JWT_TTL_SECONDS = 24 * 3600;

export const ROLE_CAPABILITY_MAP: Record<OrgRole, string[]> = {
  ADMIN: [
    'campaign:create',
    'campaign:edit',
    'escrow:refund',
    'escrow:refill',
    'team:manage',
    'analytics:view'
  ],
  MARKETING_MANAGER: ['campaign:create', 'campaign:edit', 'analytics:view'],
  EDITOR: ['campaign:edit', 'analytics:view'],
  FINANCE: ['escrow:refund', 'escrow:refill', 'analytics:view'],
  VIEWER: ['analytics:view']
};

export interface Sep10ChallengeEnvelope {
  sep: 'SEP-0010';
  networkPassphrase: string;
  homeDomain: string;
  clientAccount: string;
  sequenceNumber: '0';
  minTime: number;
  maxTime: number;
  operations: Array<{
    type: 'manage_data';
    sourceAccount: string;
    name: string;
    value: string;
  }>;
  serverSignature: string;
}

export interface AuthJwtClaims {
  walletAddress: string;
  orgId: string | null;
  role: OrgRole | 'MEMBER';
  capabilities: string[];
  iat: number;
  exp: number;
}

function getJwtSecret(): string {
  return process.env.JWT_SECRET || 'stormsale-dev-sep10-jwt-secret';
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export function crc16Xmodem(data: Buffer): number {
  let crc = 0x0000;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

export function encodeStellarGAddress(rawEd25519PubKey: Buffer): string {
  const payload = Buffer.concat([Buffer.from([STELLAR_ACCOUNT_VERSION_BYTE]), rawEd25519PubKey]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc16Xmodem(payload), 0);
  const full = Buffer.concat([payload, checksum]);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of full) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function decodeStellarGAddress(address: string): Buffer {
  const normalized = address.trim().toUpperCase();
  if (!/^G[A-Z2-7]{55}$/.test(normalized)) {
    throw new Error('Invalid Stellar G-address');
  }
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of normalized) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const buf = Buffer.from(bytes);
  if (buf.length !== 35 || buf[0] !== STELLAR_ACCOUNT_VERSION_BYTE) {
    throw new Error('Invalid Stellar address version');
  }
  const payload = buf.subarray(0, 33);
  if (crc16Xmodem(payload) !== buf.readUInt16LE(33)) {
    throw new Error('Invalid Stellar address checksum');
  }
  return payload.subarray(1);
}

export function computeSep10ChallengeHash(
  envelope: Omit<Sep10ChallengeEnvelope, 'serverSignature'>
): Buffer {
  const networkId = crypto.createHash('sha256').update(envelope.networkPassphrase).digest();
  const body = Buffer.from(JSON.stringify(envelope), 'utf8');
  return crypto.createHash('sha256').update(Buffer.concat([networkId, body])).digest();
}

export function generateSep10Challenge(options: {
  walletAddress: string;
  homeDomain?: string;
  networkPassphrase?: string;
  nowSeconds?: number;
  jwtSecret?: string;
}): { transaction: string; network_passphrase: string; envelope: Sep10ChallengeEnvelope } {
  const clientAccount = options.walletAddress.trim().toUpperCase();
  decodeStellarGAddress(clientAccount);

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const homeDomain = options.homeDomain ?? DEFAULT_HOME_DOMAIN;
  const networkPassphrase = options.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
  const nonce = crypto.randomBytes(48).toString('base64');

  const unsigned: Omit<Sep10ChallengeEnvelope, 'serverSignature'> = {
    sep: 'SEP-0010',
    networkPassphrase,
    homeDomain,
    clientAccount,
    sequenceNumber: '0',
    minTime: nowSeconds,
    maxTime: nowSeconds + CHALLENGE_TTL_SECONDS,
    operations: [
      {
        type: 'manage_data',
        sourceAccount: clientAccount,
        name: `${homeDomain} auth`,
        value: nonce
      }
    ]
  };

  const challengeHash = computeSep10ChallengeHash(unsigned);
  const serverSignature = crypto
    .createHmac('sha256', options.jwtSecret ?? getJwtSecret())
    .update(challengeHash)
    .digest('hex');

  const envelope: Sep10ChallengeEnvelope = { ...unsigned, serverSignature };
  const transaction = base64UrlEncode(JSON.stringify(envelope));

  return {
    transaction,
    network_passphrase: networkPassphrase,
    envelope
  };
}

export function verifySep10SignedChallenge(options: {
  transaction: string;
  clientSignature: string;
  networkPassphrase?: string;
  nowSeconds?: number;
  jwtSecret?: string;
}): { valid: boolean; walletAddress?: string; reason?: string } {
  let envelope: Sep10ChallengeEnvelope;
  try {
    envelope = JSON.parse(base64UrlDecode(options.transaction).toString('utf8')) as Sep10ChallengeEnvelope;
  } catch {
    return { valid: false, reason: 'Malformed SEP-10 challenge transaction' };
  }

  if (envelope.sep !== 'SEP-0010' || envelope.sequenceNumber !== '0') {
    return { valid: false, reason: 'Challenge does not conform to SEP-10 sequence 0 requirement' };
  }

  const expectedNetwork = options.networkPassphrase ?? DEFAULT_NETWORK_PASSPHRASE;
  if (envelope.networkPassphrase !== expectedNetwork) {
    return { valid: false, reason: 'Network passphrase mismatch' };
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (nowSeconds < envelope.minTime || nowSeconds > envelope.maxTime) {
    return { valid: false, reason: 'SEP-10 challenge expired or not yet valid' };
  }

  const { serverSignature, ...unsigned } = envelope;
  const challengeHash = computeSep10ChallengeHash(unsigned);
  const expectedServerSig = crypto
    .createHmac('sha256', options.jwtSecret ?? getJwtSecret())
    .update(challengeHash)
    .digest('hex');

  if (
    !serverSignature ||
    serverSignature.length !== expectedServerSig.length ||
    !crypto.timingSafeEqual(Buffer.from(serverSignature, 'hex'), Buffer.from(expectedServerSig, 'hex'))
  ) {
    return { valid: false, reason: 'Invalid server signature on SEP-10 challenge' };
  }

  try {
    const rawPubKey = decodeStellarGAddress(envelope.clientAccount);
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPubKey]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    const sigBuf = Buffer.from(options.clientSignature, 'base64');
    if (sigBuf.length !== 64 || !crypto.verify(null, challengeHash, keyObj, sigBuf)) {
      return { valid: false, reason: 'Invalid client Ed25519 signature' };
    }
  } catch {
    return { valid: false, reason: 'Failed to verify client Ed25519 signature' };
  }

  return { valid: true, walletAddress: envelope.clientAccount };
}

export function signAuthJwt(
  payload: Omit<AuthJwtClaims, 'iat' | 'exp'>,
  options: { nowSeconds?: number; ttlSeconds?: number; secret?: string } = {}
): string {
  const iat = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + (options.ttlSeconds ?? JWT_TTL_SECONDS);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify({ ...payload, iat, exp }));
  const signingInput = `${header}.${body}`;
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', options.secret ?? getJwtSecret()).update(signingInput).digest()
  );
  return `${signingInput}.${sig}`;
}

export function verifyAuthJwt(
  token: string,
  options: { nowSeconds?: number; secret?: string } = {}
): { valid: boolean; claims?: AuthJwtClaims; reason?: string } {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'Malformed JWT' };
  }
  const [header, body, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', options.secret ?? getJwtSecret()).update(`${header}.${body}`).digest()
  );
  if (
    sig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))
  ) {
    return { valid: false, reason: 'Invalid JWT signature' };
  }

  try {
    const claims = JSON.parse(base64UrlDecode(body).toString('utf8')) as AuthJwtClaims;
    const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== 'number' || nowSeconds >= claims.exp) {
      return { valid: false, reason: 'JWT expired' };
    }
    return { valid: true, claims };
  } catch {
    return { valid: false, reason: 'Corrupted JWT payload' };
  }
}

export class AuthService {
  createChallenge(walletAddress: string) {
    return generateSep10Challenge({ walletAddress });
  }

  async exchangeToken(params: {
    transaction: string;
    clientSignature: string;
    orgId?: string;
  }) {
    const verification = verifySep10SignedChallenge({
      transaction: params.transaction,
      clientSignature: params.clientSignature
    });
    if (!verification.valid || !verification.walletAddress) {
      throw new Error(verification.reason || 'Unauthorized SEP-10 signature');
    }

    const walletLower = verification.walletAddress.toLowerCase();
    let orgId: string | null = params.orgId ?? null;
    let role: OrgRole | 'MEMBER' = 'MEMBER';
    let capabilities: string[] = [];

    if (orgId) {
      const member = await prisma.teamMember.findUnique({
        where: {
          organizationId_walletAddress: {
            organizationId: orgId,
            walletAddress: walletLower
          }
        }
      });
      if (member && member.status === 'verified') {
        role = member.role;
        capabilities = ROLE_CAPABILITY_MAP[member.role];
      }
    }

    const token = signAuthJwt({
      walletAddress: verification.walletAddress,
      orgId,
      role,
      capabilities
    });

    return {
      token,
      expiresIn: JWT_TTL_SECONDS,
      walletAddress: verification.walletAddress,
      orgId,
      role,
      capabilities
    };
  }
}
