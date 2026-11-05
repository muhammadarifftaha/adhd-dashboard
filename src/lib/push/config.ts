import { b64url, type VapidConfig } from "./crypto";

/**
 * Web push is an optional feature: with none of the VAPID_* variables set it is
 * simply off (no UI offered, nothing sent). Setting only some of them is a
 * misconfiguration, so that fails loudly instead of silently half-working.
 *
 *   VAPID_PUBLIC_KEY   uncompressed P-256 public key, base64url
 *   VAPID_PRIVATE_KEY  raw P-256 private key, base64url
 *   VAPID_SUBJECT      a contact for push-service operators: mailto: or https: URL
 *
 * Generate a key pair with `pnpm push:keys`.
 */
export function getVapidConfig(): VapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;

  if (!publicKey && !privateKey && !subject) return null;

  const missing = [
    !publicKey && "VAPID_PUBLIC_KEY",
    !privateKey && "VAPID_PRIVATE_KEY",
    !subject && "VAPID_SUBJECT",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Web push is partially configured: ${missing.join(", ")} not set.`);
  }
  if (!/^(mailto:|https:\/\/)/.test(subject!)) {
    throw new Error("VAPID_SUBJECT must be a mailto: address or an https: URL.");
  }
  if (b64url.decode(publicKey!).length !== 65) {
    throw new Error("VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 key (base64url).");
  }
  if (b64url.decode(privateKey!).length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY must be a 32-byte P-256 key (base64url).");
  }

  return { publicKey: publicKey!, privateKey: privateKey!, subject: subject! };
}

/** True when push is fully configured. Throws on a half-configured setup. */
export function isPushConfigured(): boolean {
  return getVapidConfig() !== null;
}
