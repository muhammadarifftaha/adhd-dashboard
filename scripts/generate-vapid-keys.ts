/**
 * Generate a VAPID key pair for web push and print the .env lines to add.
 *
 *   pnpm push:keys
 *
 * The private key is a secret: keep it in .env, never commit it. If you rotate the
 * keys, existing browser subscriptions stop working and each user re-enables push.
 *
 * Imports the crypto module by relative path so it runs standalone under tsx.
 */
import { generateVapidKeys } from "../src/lib/push/crypto";

const { publicKey, privateKey } = generateVapidKeys();

console.log(`# Add these to .env (VAPID_SUBJECT must be a real contact: a mailto: or https: URL)
VAPID_PUBLIC_KEY="${publicKey}"
VAPID_PRIVATE_KEY="${privateKey}"
VAPID_SUBJECT="mailto:you@example.com"`);
