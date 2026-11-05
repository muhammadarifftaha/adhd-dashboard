// Web Push cryptography, on Node's built-in `crypto` only (no dependencies):
//  - RFC 8291  message encryption (ECDH P-256 + HKDF-SHA-256, "aes128gcm" coding)
//  - RFC 8188  the encrypted content-coding header and record layout
//  - RFC 8292  VAPID: the signed token that identifies this server to the push service
//
// Server-only. Never import this from a client component.
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";

export const b64url = {
  encode: (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url"),
  decode: (text: string): Buffer => Buffer.from(text, "base64url"),
};

const P256 = "prime256v1";
const UNCOMPRESSED_POINT_LENGTH = 65; // 0x04 || X(32) || Y(32)
const AUTH_SECRET_LENGTH = 16;
const SALT_LENGTH = 16;
const TAG_LENGTH = 16;

// The whole message must fit in 4096 bytes (RFC 8030 §7.2 minimum a push service
// must accept). Fixed overhead: 86-byte header + 1 delimiter byte + 16-byte tag.
const RECORD_SIZE = 4096;
const HEADER_LENGTH = SALT_LENGTH + 4 + 1 + UNCOMPRESSED_POINT_LENGTH;
export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - HEADER_LENGTH - 1 - TAG_LENGTH; // 3993

/** The browser's subscription keys, both base64url, as `PushSubscription.toJSON()` gives them. */
export type RecipientKeys = { p256dh: string; auth: string };

export type EncryptOptions = {
  /** Fixed salt and sender key: ONLY for known-answer tests. Production uses fresh random ones. */
  salt?: Buffer;
  /** Sender (application server) ECDH private key, raw 32 bytes, base64url. */
  senderPrivateKey?: string;
};

/**
 * Check that a base64url string is a valid recipient key pair component and
 * return its bytes. The browser's public key must be an uncompressed P-256 point
 * and the auth secret exactly 16 bytes (RFC 8291 §3.2).
 */
export function parseRecipientKeys(keys: RecipientKeys): { uaPublic: Buffer; authSecret: Buffer } {
  const uaPublic = b64url.decode(keys.p256dh);
  const authSecret = b64url.decode(keys.auth);
  if (uaPublic.length !== UNCOMPRESSED_POINT_LENGTH || uaPublic[0] !== 0x04) {
    throw new Error("Invalid push subscription key: p256dh must be an uncompressed P-256 point.");
  }
  if (authSecret.length !== AUTH_SECRET_LENGTH) {
    throw new Error("Invalid push subscription key: auth must be 16 bytes.");
  }
  return { uaPublic, authSecret };
}

/**
 * Encrypt a push message for one subscription (RFC 8291) and frame it as a single
 * RFC 8188 record. Returns the request body: header (86 bytes) || ciphertext+tag.
 */
export function encryptPayload(
  plaintext: Uint8Array,
  keys: RecipientKeys,
  options: EncryptOptions = {},
): Buffer {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Push payload too large: ${plaintext.length} > ${MAX_PLAINTEXT_BYTES} bytes.`);
  }
  const { uaPublic, authSecret } = parseRecipientKeys(keys);

  // A fresh sender key pair and salt for every message.
  const ecdh = createECDH(P256);
  if (options.senderPrivateKey) ecdh.setPrivateKey(b64url.decode(options.senderPrivateKey));
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // uncompressed, 65 bytes
  const salt = options.salt ?? randomBytes(SALT_LENGTH);

  // computeSecret throws if the recipient's public key is not a point on P-256,
  // which is exactly the validation RFC 8291 §7 requires.
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const hkdf = (ikm: Uint8Array, hkdfSalt: Uint8Array, info: Buffer, length: number) =>
    Buffer.from(hkdfSync("sha256", ikm, hkdfSalt, info, length));

  // RFC 8291 §3.3: mix the ECDH secret with the subscription's auth secret.
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hkdf(ecdhSecret, authSecret, keyInfo, 32);

  // RFC 8188 §2.2/2.3: content-encryption key and nonce from the IKM and salt.
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  // Single record: plaintext, then the 0x02 "last record" delimiter (no padding).
  const cipher = createCipheriv("aes-128-gcm", cek, nonce, { authTagLength: TAG_LENGTH });
  const encrypted = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  // RFC 8188 §2.1 header: salt(16) || rs(4, big-endian) || idlen(1) || keyid.
  // Per RFC 8291 §4 the keyid is the sender's public key.
  const header = Buffer.alloc(HEADER_LENGTH);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, SALT_LENGTH);
  header.writeUInt8(asPublic.length, SALT_LENGTH + 4);
  asPublic.copy(header, SALT_LENGTH + 5);

  return Buffer.concat([header, encrypted]);
}

/* ── VAPID (RFC 8292) ──────────────────────────────────────────────────── */

export type VapidConfig = {
  /** A contact for the push service operator: `mailto:` or `https:` URL. */
  subject: string;
  /** Uncompressed P-256 public key, base64url (65 bytes). */
  publicKey: string;
  /** Raw P-256 private key, base64url (32 bytes). */
  privateKey: string;
};

/** Generate a VAPID key pair in the format the env vars and browsers expect. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH(P256);
  ecdh.generateKeys();
  // getPrivateKey() can drop leading zero bytes; the raw key is always 32 bytes.
  const privateKey = ecdh.getPrivateKey().subarray(-32);
  const padded = Buffer.concat([Buffer.alloc(32 - privateKey.length), privateKey]);
  return { publicKey: b64url.encode(ecdh.getPublicKey()), privateKey: b64url.encode(padded) };
}

function importVapidPrivateKey(vapid: VapidConfig) {
  const publicKey = b64url.decode(vapid.publicKey);
  if (publicKey.length !== UNCOMPRESSED_POINT_LENGTH || publicKey[0] !== 0x04) {
    throw new Error("VAPID public key must be an uncompressed P-256 point (65 bytes).");
  }
  const privateKey = b64url.decode(vapid.privateKey);
  if (privateKey.length !== 32) throw new Error("VAPID private key must be 32 bytes.");

  return createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: b64url.encode(publicKey.subarray(1, 33)),
      y: b64url.encode(publicKey.subarray(33, 65)),
      d: b64url.encode(privateKey),
    },
  });
}

// The token may live up to 24h (RFC 8292 §2); use half that. It's re-signed per request.
const VAPID_TOKEN_TTL_SECONDS = 12 * 60 * 60;

/**
 * The `Authorization` header value identifying this server to the push service
 * at `endpoint`: `vapid t=<ES256 JWT>, k=<public key>`.
 */
export function vapidAuthorization(
  endpoint: string,
  vapid: VapidConfig,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const audience = new URL(endpoint).origin; // scheme + host (+ port), no path
  const encode = (value: object) => b64url.encode(Buffer.from(JSON.stringify(value)));
  const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({
    aud: audience,
    exp: nowSeconds + VAPID_TOKEN_TTL_SECONDS,
    sub: vapid.subject,
  })}`;

  // ES256 JWTs use the raw r||s signature (IEEE P1363), not Node's default DER.
  const signature = sign("sha256", Buffer.from(unsigned), {
    key: importVapidPrivateKey(vapid),
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${unsigned}.${b64url.encode(signature)}, k=${vapid.publicKey}`;
}
