import crypto from 'crypto';
import { prisma } from '../config/prisma';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const STELLAR_ACCOUNT_VERSION_BYTE = 6 << 3; // 'G'
export const DEFAULT_TRANSFER_TTL_SECONDS = 3600;

export interface RegisterReferralInput {
  recruiterAddress: string;
  childAddress: string;
  tier?: number;
  overrideRatePercent?: number;
  directCommissionRatePercent?: number;
}

export interface CalculateCommissionSplitInput {
  saleAmountXlm: number;
  totalCommissionRatePercent: number;
  sellingAffiliateAddress: string;
  recruiterAddress?: string;
  overrideRatePercent?: number;
}

export interface TransferRequestInput {
  oldRecruiterAddress: string;
  newRecruiterAddress: string;
  childAddresses?: string[];
  ttlSeconds?: number;
}

export interface TransferAgreement {
  transferId: string;
  oldRecruiterAddress: string;
  newRecruiterAddress: string;
  childAddresses: string[];
  expiresAt: string;
  canonicalMessage: string;
}

export interface TransferConfirmInput {
  transferId: string;
  oldRecruiterAddress: string;
  newRecruiterAddress: string;
  childAddresses?: string[];
  expiresAt: string;
  oldRecruiterSignature: string;
  newRecruiterSignature: string;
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

export function encodeStellarPublicKey(rawEd25519PubKey: Buffer): string {
  if (rawEd25519PubKey.length !== 32) {
    throw new Error('Ed25519 public key must be 32 bytes');
  }
  const payload = Buffer.concat([Buffer.from([STELLAR_ACCOUNT_VERSION_BYTE]), rawEd25519PubKey]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc16Xmodem(payload), 0);
  const full = Buffer.concat([payload, checksum]);

  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of full) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeStellarPublicKey(stellarAddress: string): Buffer {
  const normalized = stellarAddress.trim().toUpperCase();
  if (!/^G[A-Z2-7]{55}$/.test(normalized)) {
    throw new Error('Invalid Stellar G-address format');
  }
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of normalized) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character in Stellar address');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const buf = Buffer.from(bytes);
  if (buf.length !== 35 || buf[0] !== STELLAR_ACCOUNT_VERSION_BYTE) {
    throw new Error('Invalid Stellar account version byte');
  }
  const payload = buf.subarray(0, 33);
  const expectedCrc = crc16Xmodem(payload);
  const actualCrc = buf.readUInt16LE(33);
  if (expectedCrc !== actualCrc) {
    throw new Error('Invalid Stellar address checksum');
  }
  return payload.subarray(1);
}

export function verifyStellarEd25519Signature(
  stellarAddress: string,
  message: string,
  signatureBase64: string
): boolean {
  try {
    const rawPubKey = decodeStellarPublicKey(stellarAddress);
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPubKey]);
    const keyObj = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    const sigBuf = Buffer.from(signatureBase64, 'base64');
    if (sigBuf.length !== 64) {
      return false;
    }
    return crypto.verify(null, Buffer.from(message, 'utf8'), keyObj, sigBuf);
  } catch {
    return false;
  }
}

export function buildTransferCanonicalMessage(params: {
  transferId: string;
  oldRecruiterAddress: string;
  newRecruiterAddress: string;
  childAddresses: string[];
  expiresAt: string;
}): string {
  const sortedChildren = [...params.childAddresses].map((c) => c.toLowerCase()).sort();
  return [
    'STORMSALE_RECRUITER_TRANSFER_V1',
    `transferId=${params.transferId}`,
    `oldRecruiter=${params.oldRecruiterAddress.toUpperCase()}`,
    `newRecruiter=${params.newRecruiterAddress.toUpperCase()}`,
    `children=${sortedChildren.join(',') || '*'}`,
    `expiresAt=${params.expiresAt}`
  ].join('\n');
}

export function createTransferAgreement(
  input: TransferRequestInput,
  now: Date = new Date()
): TransferAgreement {
  const oldAddr = input.oldRecruiterAddress.trim().toUpperCase();
  const newAddr = input.newRecruiterAddress.trim().toUpperCase();
  if (oldAddr === newAddr) {
    throw new Error('Old recruiter and new recruiter addresses must be different');
  }
  decodeStellarPublicKey(oldAddr);
  decodeStellarPublicKey(newAddr);

  const ttl = input.ttlSeconds ?? DEFAULT_TRANSFER_TTL_SECONDS;
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 86400 * 7) {
    throw new Error('ttlSeconds must be between 1 and 604800');
  }

  const transferId = 'xfr_' + crypto.randomBytes(12).toString('hex');
  const childAddresses = (input.childAddresses ?? []).map((c) => c.trim().toLowerCase()).sort();
  const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();
  const canonicalMessage = buildTransferCanonicalMessage({
    transferId,
    oldRecruiterAddress: oldAddr,
    newRecruiterAddress: newAddr,
    childAddresses,
    expiresAt
  });

  return {
    transferId,
    oldRecruiterAddress: oldAddr,
    newRecruiterAddress: newAddr,
    childAddresses,
    expiresAt,
    canonicalMessage
  };
}

export function verifyMutualTransferSignatures(
  input: TransferConfirmInput,
  now: Date = new Date()
): { valid: boolean; reason?: string; canonicalMessage: string } {
  const oldAddr = input.oldRecruiterAddress.trim().toUpperCase();
  const newAddr = input.newRecruiterAddress.trim().toUpperCase();
  if (oldAddr === newAddr) {
    return { valid: false, reason: 'Cannot transfer referrals to the same recruiter', canonicalMessage: '' };
  }

  const expiryDate = new Date(input.expiresAt);
  if (Number.isNaN(expiryDate.getTime()) || expiryDate.getTime() <= now.getTime()) {
    return { valid: false, reason: 'Transfer agreement has expired', canonicalMessage: '' };
  }

  const childAddresses = (input.childAddresses ?? []).map((c) => c.trim().toLowerCase()).sort();
  const canonicalMessage = buildTransferCanonicalMessage({
    transferId: input.transferId,
    oldRecruiterAddress: oldAddr,
    newRecruiterAddress: newAddr,
    childAddresses,
    expiresAt: input.expiresAt
  });

  if (!verifyStellarEd25519Signature(oldAddr, canonicalMessage, input.oldRecruiterSignature)) {
    return { valid: false, reason: 'Invalid old recruiter cryptographic signature', canonicalMessage };
  }
  if (!verifyStellarEd25519Signature(newAddr, canonicalMessage, input.newRecruiterSignature)) {
    return { valid: false, reason: 'Invalid new recruiter cryptographic signature', canonicalMessage };
  }

  return { valid: true, canonicalMessage };
}

export class ReferralService {
  async registerReferral(data: RegisterReferralInput) {
    const recruiter = data.recruiterAddress.toLowerCase();
    const child = data.childAddress.toLowerCase();

    if (recruiter === child) {
      throw new Error('Affiliate cannot recruit themselves');
    }

    const existing = await prisma.referralRelation.findUnique({
      where: { childAddress: child }
    });

    if (existing) {
      throw new Error('Sub-affiliate is already recruited by ' + existing.recruiterAddress);
    }

    return prisma.referralRelation.create({
      data: {
        recruiterAddress: recruiter,
        childAddress: child,
        tier: data.tier ?? 1,
        overrideRatePercent: data.overrideRatePercent ?? 2.0,
        directCommissionRatePercent: data.directCommissionRatePercent ?? 8.0,
        status: 'active'
      }
    });
  }

  requestRecruiterTransfer(input: TransferRequestInput, now: Date = new Date()): TransferAgreement {
    return createTransferAgreement(input, now);
  }

  async confirmRecruiterTransfer(input: TransferConfirmInput, now: Date = new Date()) {
    const verification = verifyMutualTransferSignatures(input, now);
    if (!verification.valid) {
      throw new Error(verification.reason || 'Mutual signature verification failed');
    }

    const oldRecruiter = input.oldRecruiterAddress.toLowerCase();
    const newRecruiter = input.newRecruiterAddress.toLowerCase();
    const childFilter =
      input.childAddresses && input.childAddresses.length > 0
        ? { in: input.childAddresses.map((c) => c.toLowerCase()) }
        : undefined;

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.referralRelation.updateMany({
        where: {
          recruiterAddress: oldRecruiter,
          ...(childFilter ? { childAddress: childFilter } : {})
        },
        data: {
          recruiterAddress: newRecruiter
        }
      });
      return updated;
    });

    return {
      transferId: input.transferId,
      oldRecruiterAddress: oldRecruiter,
      newRecruiterAddress: newRecruiter,
      transferredCount: result.count,
      preservedHistoricalMetrics: true
    };
  }

  async getRecruiterTree(recruiterAddress: string) {
    const recruiter = recruiterAddress.toLowerCase();
    const tier1 = await prisma.referralRelation.findMany({
      where: { recruiterAddress: recruiter }
    });

    const childrenTree: Array<Record<string, unknown>> = [];
    let secondTierCount = 0;
    let totalSalesVolumeXlm = 0;
    let totalOverrideEarnedXlm = 0;

    for (const t1 of tier1) {
      totalSalesVolumeXlm += t1.salesVolumeXlm;
      totalOverrideEarnedXlm += t1.overrideEarnedXlm;

      const subRecruits = await prisma.referralRelation.findMany({
        where: { recruiterAddress: t1.childAddress }
      });
      secondTierCount += subRecruits.length;

      childrenTree.push({
        ...t1,
        children: subRecruits
      });
    }

    return {
      masterAddress: recruiter,
      directRecruitsCount: tier1.length,
      secondTierRecruitsCount: secondTierCount,
      totalSalesVolumeXlm,
      totalOverrideEarnedXlm,
      tree: childrenTree
    };
  }

  calculateCommissionSplit(input: CalculateCommissionSplitInput) {
    const {
      saleAmountXlm,
      totalCommissionRatePercent,
      sellingAffiliateAddress,
      recruiterAddress,
      overrideRatePercent = 2.0
    } = input;

    const totalCommissionXlm = Number(((saleAmountXlm * totalCommissionRatePercent) / 100).toFixed(7));
    const hasRecruiter = Boolean(recruiterAddress && recruiterAddress.trim().length > 0);

    let recruiterOverrideCommissionXlm = 0;
    let sellingAffiliateCommissionXlm = totalCommissionXlm;
    let recruiterRate = 0;
    let sellingRate = totalCommissionRatePercent;

    if (hasRecruiter) {
      recruiterRate = overrideRatePercent;
      sellingRate = Math.max(0, totalCommissionRatePercent - recruiterRate);
      recruiterOverrideCommissionXlm = Number(((saleAmountXlm * recruiterRate) / 100).toFixed(7));
      sellingAffiliateCommissionXlm = Number(Math.max(0, totalCommissionXlm - recruiterOverrideCommissionXlm).toFixed(7));
    }

    const STROOPS_PER_XLM = 10000000;
    const sellingAffiliateStroops = BigInt(Math.round(sellingAffiliateCommissionXlm * STROOPS_PER_XLM));
    const recruiterOverrideStroops = BigInt(Math.round(recruiterOverrideCommissionXlm * STROOPS_PER_XLM));

    const splitRatioLabel = hasRecruiter
      ? `${Math.round((sellingRate / totalCommissionRatePercent) * 100)}% / ${Math.round((recruiterRate / totalCommissionRatePercent) * 100)}%`
      : '100% / 0%';

    return {
      saleAmountXlm,
      totalCommissionRatePercent,
      totalCommissionXlm,
      sellingAffiliateAddress: sellingAffiliateAddress.toLowerCase(),
      sellingAffiliateRatePercent: sellingRate,
      sellingAffiliateCommissionXlm,
      sellingAffiliateStroops: sellingAffiliateStroops.toString(),
      recruiterAddress: recruiterAddress ? recruiterAddress.toLowerCase() : null,
      recruiterOverrideRatePercent: recruiterRate,
      recruiterOverrideCommissionXlm,
      recruiterOverrideStroops: recruiterOverrideStroops.toString(),
      hasRecruiter,
      splitRatioLabel
    };
  }

  async recordSale(childAddress: string, saleAmountXlm: number, overrideEarnedXlm: number) {
    const child = childAddress.toLowerCase();
    const relation = await prisma.referralRelation.findUnique({
      where: { childAddress: child }
    });

    if (!relation) {
      return null;
    }

    return prisma.referralRelation.update({
      where: { id: relation.id },
      data: {
        salesVolumeXlm: relation.salesVolumeXlm + saleAmountXlm,
        overrideEarnedXlm: relation.overrideEarnedXlm + overrideEarnedXlm,
        salesCount: relation.salesCount + 1
      }
    });
  }
}
