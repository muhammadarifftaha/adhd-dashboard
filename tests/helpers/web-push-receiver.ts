import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

import { b64url } from "@/lib/push/crypto";

/**
 * The browser's side of web push, implemented independently of the sender (it
 * follows RFC 8291 §3.4 from the *user agent* column), so a test can prove that
 * what we encrypt is what a real receiver would decrypt.
 */

export type TestSubscription = {
  /** What the browser would hand the server (`PushSubscription.toJSON().keys`). */
  keys: { p256dh: string; auth: string };
  /** Kept by the "browser" so it can decrypt. */
  uaPrivate: string;
};

/** A fresh browser-style subscription key set. */
export function makeSubscription(): TestSubscription {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    keys: { p256dh: b64url.encode(ecdh.getPublicKey()), auth: b64url.encode(randomBytes(16)) },
    uaPrivate: b64url.encode(ecdh.getPrivateKey()),
  };
}

/** Decrypt a push request body the way a user agent does. Throws if it doesn't authenticate. */
export function decryptPush(body: Buffer, sub: { uaPrivate: string; p256dh: string; auth: string }): Buffer {
  // RFC 8188 header: salt(16) || rs(4) || idlen(1) || keyid(idlen)
  const salt = body.subarray(0, 16);
  const idLength = body[20];
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);

  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(b64url.decode(sub.uaPrivate));
  const uaPublic = b64url.decode(sub.p256dh);
  const ecdhSecret = ecdh.computeSecret(asPublic);

  const hkdf = (ikm: Uint8Array, hkdfSalt: Uint8Array, info: Buffer, length: number) =>
    Buffer.from(hkdfSync("sha256", ikm, hkdfSalt, info, length));
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hkdf(ecdhSecret, b64url.decode(sub.auth), keyInfo, 32);
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  const decipher = createDecipheriv("aes-128-gcm", cek, nonce, { authTagLength: 16 });
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);

  // RFC 8188 §2: strip zero padding, then the delimiter must be 0x02 (last record).
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0x00) end--;
  if (end === 0 || padded[end - 1] !== 0x02) throw new Error("Invalid padding delimiter");
  return padded.subarray(0, end - 1);
}
