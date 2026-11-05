import { createPublicKey, verify } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  MAX_PLAINTEXT_BYTES,
  b64url,
  encryptPayload,
  generateVapidKeys,
  vapidAuthorization,
} from "@/lib/push/crypto";

import { decryptPush, makeSubscription } from "../helpers/web-push-receiver";

// ── RFC 8291 §5 / Appendix A: a complete worked example with fixed keys ─────
// https://www.rfc-editor.org/rfc/rfc8291#section-5
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  senderPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  // Section 5's request body. (The RFC's sample says "Content-Length: 145", but
  // this body is 144 bytes: 86 header + 41 message + 1 delimiter + 16 tag. That
  // is a known erratum, so we compare the body, not the number.)
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  // Appendix A: the AES-GCM output alone (ciphertext || tag), after the header.
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

const encryptRfcExample = () =>
  encryptPayload(
    Buffer.from(RFC.plaintext),
    { p256dh: RFC.receiverPublic, auth: RFC.auth },
    { salt: b64url.decode(RFC.salt), senderPrivateKey: RFC.senderPrivate },
  );

describe("RFC 8291 message encryption", () => {
  it("reproduces the RFC's published request body byte for byte", () => {
    const body = encryptRfcExample();
    expect(b64url.encode(body)).toBe(RFC.body);
    expect(body.length).toBe(144);
  });

  it("produces the RFC's header and ciphertext as separate parts", () => {
    const body = encryptRfcExample();
    // 86-byte header: salt, record size 4096, key id length 65, sender public key.
    expect(b64url.encode(body.subarray(0, 16))).toBe(RFC.salt);
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body[20]).toBe(65);
    expect(b64url.encode(body.subarray(21, 86))).toBe(RFC.senderPublic);
    expect(b64url.encode(body.subarray(86))).toBe(RFC.ciphertext);
  });

  it("is decrypted by an independent receiver back to the RFC's plaintext", () => {
    const plaintext = decryptPush(encryptRfcExample(), {
      uaPrivate: RFC.receiverPrivate,
      p256dh: RFC.receiverPublic,
      auth: RFC.auth,
    });
    expect(plaintext.toString()).toBe(RFC.plaintext);
  });

  it("round-trips a fresh random subscription (random salt and sender key each time)", () => {
    const sub = makeSubscription();
    const message = JSON.stringify({ title: "Call the dentist", body: "Ask about Tuesday ✓" });

    const a = encryptPayload(Buffer.from(message), sub.keys);
    const b = encryptPayload(Buffer.from(message), sub.keys);

    expect(decryptPush(a, { uaPrivate: sub.uaPrivate, ...sub.keys }).toString()).toBe(message);
    expect(decryptPush(b, { uaPrivate: sub.uaPrivate, ...sub.keys }).toString()).toBe(message);
    // Fresh salt + sender key per message: the same message never encrypts the same way.
    expect(a.equals(b)).toBe(false);
  });

  it("cannot be decrypted by the wrong recipient or with a tampered ciphertext", () => {
    const sub = makeSubscription();
    const other = makeSubscription();
    const body = encryptPayload(Buffer.from("secret"), sub.keys);

    expect(() => decryptPush(body, { uaPrivate: other.uaPrivate, ...other.keys })).toThrow();

    const tampered = Buffer.from(body);
    tampered[tampered.length - 20] ^= 0xff;
    expect(() => decryptPush(tampered, { uaPrivate: sub.uaPrivate, ...sub.keys })).toThrow();
  });

  it("accepts a payload of exactly the maximum size and rejects one byte more", () => {
    const sub = makeSubscription();
    const max = encryptPayload(Buffer.alloc(MAX_PLAINTEXT_BYTES, 0x61), sub.keys);
    expect(max.length).toBe(4096); // the whole message fits the 4096-byte limit exactly
    expect(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT_BYTES + 1, 0x61), sub.keys)).toThrow(
      /too large/,
    );
  });

  describe("rejects malformed recipient keys", () => {
    const good = makeSubscription();
    const encrypt = (keys: { p256dh: string; auth: string }) => () =>
      encryptPayload(Buffer.from("x"), keys);

    it("wrong-length auth secret", () => {
      expect(encrypt({ ...good.keys, auth: b64url.encode(Buffer.alloc(15)) })).toThrow(/auth/);
    });

    it("a public key of the wrong length or format", () => {
      expect(encrypt({ ...good.keys, p256dh: b64url.encode(Buffer.alloc(33, 2)) })).toThrow(/p256dh/);
      const compressedStyle = Buffer.alloc(65, 1); // right length, but doesn't start with 0x04
      expect(encrypt({ ...good.keys, p256dh: b64url.encode(compressedStyle) })).toThrow(/p256dh/);
    });

    it("a well-formed point that is not on the P-256 curve", () => {
      const offCurve = Buffer.alloc(65, 1);
      offCurve[0] = 0x04;
      expect(encrypt({ ...good.keys, p256dh: b64url.encode(offCurve) })).toThrow();
    });
  });
});

describe("VAPID (RFC 8292)", () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc123?x=1";

  function publicKeyObject(publicKey: string) {
    const raw = b64url.decode(publicKey);
    return createPublicKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: b64url.encode(raw.subarray(1, 33)),
        y: b64url.encode(raw.subarray(33, 65)),
      },
    });
  }

  it("generates a key pair of the right sizes", () => {
    const { publicKey, privateKey } = generateVapidKeys();
    expect(b64url.decode(publicKey)).toHaveLength(65);
    expect(b64url.decode(publicKey)[0]).toBe(0x04);
    expect(b64url.decode(privateKey)).toHaveLength(32);
  });

  it("always yields 32-byte private keys, even when the raw value has leading zero bytes", () => {
    for (let i = 0; i < 200; i++) {
      expect(b64url.decode(generateVapidKeys().privateKey)).toHaveLength(32);
    }
  });

  it("builds a `vapid t=<jwt>, k=<key>` header with a valid ES256 signature and the right claims", () => {
    const keys = generateVapidKeys();
    const now = 1_700_000_000;
    const header = vapidAuthorization(
      endpoint,
      { subject: "mailto:admin@example.com", ...keys },
      now,
    );

    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, headerPart, claimsPart, signaturePart, k] = match!;
    expect(k).toBe(keys.publicKey);

    expect(JSON.parse(b64url.decode(headerPart).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(b64url.decode(claimsPart).toString())).toEqual({
      aud: "https://fcm.googleapis.com", // the push service's origin: no path or query
      exp: now + 12 * 60 * 60, // within the 24h maximum
      sub: "mailto:admin@example.com",
    });

    // A raw 64-byte r||s signature (not DER) that verifies against the public key.
    const signature = b64url.decode(signaturePart);
    expect(signature).toHaveLength(64);
    expect(
      verify(
        "sha256",
        Buffer.from(`${headerPart}.${claimsPart}`),
        { key: publicKeyObject(keys.publicKey), dsaEncoding: "ieee-p1363" },
        signature,
      ),
    ).toBe(true);
  });

  it("does not verify under a different key", () => {
    const keys = generateVapidKeys();
    const other = generateVapidKeys();
    const header = vapidAuthorization(endpoint, { subject: "mailto:a@example.com", ...keys });
    const [, h, c, s] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+),/.exec(header)!;
    expect(
      verify(
        "sha256",
        Buffer.from(`${h}.${c}`),
        { key: publicKeyObject(other.publicKey), dsaEncoding: "ieee-p1363" },
        b64url.decode(s),
      ),
    ).toBe(false);
  });

  it("scopes the audience to the endpoint's origin, including a non-default port", () => {
    const keys = generateVapidKeys();
    const header = vapidAuthorization("https://push.example.net:8443/push/abc", {
      subject: "mailto:a@example.com",
      ...keys,
    });
    const claims = JSON.parse(
      b64url.decode(/^vapid t=[\w-]+\.([\w-]+)\./.exec(header)![1]).toString(),
    );
    expect(claims.aud).toBe("https://push.example.net:8443");
  });

  it("rejects malformed VAPID keys", () => {
    const keys = generateVapidKeys();
    const sign = (v: Partial<typeof keys>) =>
      vapidAuthorization(endpoint, { subject: "mailto:a@example.com", ...keys, ...v });
    expect(() => sign({ privateKey: b64url.encode(Buffer.alloc(31)) })).toThrow(/32 bytes/);
    expect(() => sign({ publicKey: b64url.encode(Buffer.alloc(33, 4)) })).toThrow(/65 bytes/);
  });
});
