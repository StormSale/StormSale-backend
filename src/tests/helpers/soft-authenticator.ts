import crypto from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

/**
 * A software WebAuthn platform authenticator (ES256, "none" attestation) so the
 * passkey flow can be tested end to end without a browser. It produces the same
 * JSON a browser's PublicKeyCredential serializes to.
 */

const sha256 = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest();
const b64url = (data: Buffer | Uint8Array) => Buffer.from(data).toString('base64url');

interface StoredKey {
  credentialId: Buffer;
  privateKey: crypto.KeyObject;
  publicKey: crypto.KeyObject;
  userHandle: string;
  counter: number;
}

export class SoftAuthenticator {
  readonly keys = new Map<string, StoredKey>();

  constructor(
    public origin = 'http://localhost:5173',
    public rpId = 'localhost',
    /** Set false to simulate an authenticator that skipped user verification. */
    public userVerified = true,
  ) {}

  private flags(attested: boolean) {
    const UP = 0x01;
    const UV = 0x04;
    const AT = 0x40;
    return UP | (this.userVerified ? UV : 0) | (attested ? AT : 0);
  }

  private clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }), 'utf8');
  }

  /** navigator.credentials.create(options) */
  create(options: { challenge: string; user: { id: string }; rp?: { id?: string } }) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const credentialId = crypto.randomBytes(32);

    const coseKey = new Map<number, number | Uint8Array>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ]);
    const cose = Buffer.from(isoCBOR.encode(coseKey));

    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(credentialId.length);
    const authData = Buffer.concat([
      sha256(this.rpId), // the RP id this authenticator binds to (tests can make it mismatch)
      Buffer.from([this.flags(true)]),
      Buffer.alloc(4), // signCount 0
      Buffer.alloc(16), // AAGUID
      idLength,
      credentialId,
      cose,
    ]);
    const attestationObject = Buffer.from(
      isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]) as never),
    );

    this.keys.set(b64url(credentialId), {
      credentialId,
      privateKey,
      publicKey,
      userHandle: options.user.id,
      counter: 0,
    });

    return {
      id: b64url(credentialId),
      rawId: b64url(credentialId),
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64url(this.clientData('webauthn.create', options.challenge)),
        attestationObject: b64url(attestationObject),
        transports: ['internal'],
      },
      authenticatorAttachment: 'platform' as const,
      clientExtensionResults: {},
    };
  }

  /** navigator.credentials.get(options); uses `credentialId` or the first key. */
  get(options: { challenge: string; rpId?: string }, credentialId?: string) {
    const id = credentialId ?? [...this.keys.keys()][0];
    const key = this.keys.get(id);
    if (!key) throw new Error('no such credential');
    key.counter += 1;

    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(key.counter);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([this.flags(false)]), counter]);
    const clientDataJSON = this.clientData('webauthn.get', options.challenge);
    const signature = crypto.sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), key.privateKey);

    return {
      id,
      rawId: id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        userHandle: key.userHandle,
      },
      authenticatorAttachment: 'platform' as const,
      clientExtensionResults: {},
    };
  }
}
