import crypto from 'crypto';
import { Keypair } from '@stellar/stellar-sdk';

/**
 * SEP-53 message signing: the wallet signs SHA-256("Stellar Signed Message:\n" + message)
 * with its ed25519 key. Freighter's `signMessage` and other SEP-53 wallets produce this,
 * and any keypair-based signer (e.g. the passkey vault) can reproduce it with
 * `keypair.sign(sep53Digest(message))`.
 */
const SEP53_PREFIX = 'Stellar Signed Message:\n';

export function sep53Digest(message: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(Buffer.concat([Buffer.from(SEP53_PREFIX, 'utf8'), Buffer.from(message, 'utf8')]))
    .digest();
}

function decodeSignature(signature: string): Buffer | null {
  const value = signature.trim();
  if (/^[0-9a-fA-F]{128}$/.test(value)) return Buffer.from(value, 'hex');
  const buffer = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return buffer.length === 64 ? buffer : null;
}

/** True when `signature` (base64, base64url or hex) is a valid SEP-53 signature by `address`. */
export function verifySep53Signature(address: string, message: string, signature: string): boolean {
  const signatureBytes = decodeSignature(signature);
  if (!signatureBytes) return false;
  try {
    return Keypair.fromPublicKey(address).verify(sep53Digest(message), signatureBytes);
  } catch {
    return false;
  }
}
