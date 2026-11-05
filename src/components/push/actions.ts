"use server";

import { headers } from "next/headers";
import * as z from "zod";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { encryptPayload } from "@/lib/push/crypto";
import { getVapidConfig } from "@/lib/push/config";
import { isAllowedPushEndpoint } from "@/lib/push/endpoints";
import { MAX_PUSH_SUBSCRIPTIONS_PER_USER, type PushConfig } from "@/lib/schema/push";

const DISABLED: PushConfig = { enabled: false, publicKey: null };

/** Whether push is set up on this server, and the public key to subscribe with. */
export async function getPushConfig(): Promise<PushConfig> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return DISABLED;

  try {
    const vapid = getVapidConfig();
    return vapid ? { enabled: true, publicKey: vapid.publicKey } : DISABLED;
  } catch (error) {
    logger.error({ error, module: "push" }, "Web push is misconfigured");
    return DISABLED;
  }
}

// The shape of `PushSubscription.toJSON()` from the browser.
const subscriptionSchema = z.object({
  endpoint: z.string().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
});

type ActionResult = { error: string } | undefined;

/** Register (or refresh) this browser's push subscription for the signed-in user. */
export async function savePushSubscription(input: unknown): Promise<ActionResult> {
  const log = logger.child({ function: "savePushSubscription", module: "push" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in." };

  let configured: boolean;
  try {
    configured = getVapidConfig() !== null;
  } catch {
    configured = false;
  }
  if (!configured) return { error: "Push notifications aren't set up on this server." };

  // Public Server Action: validate everything the client sent.
  const parsed = subscriptionSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid push subscription." };
  const { endpoint, keys } = parsed.data;

  // SECURITY: the server will POST to this URL later, so only known push
  // services are accepted (see endpoints.ts).
  if (!isAllowedPushEndpoint(endpoint)) {
    return { error: "That push service isn't supported." };
  }

  // Reject keys that are malformed or not a point on P-256 now, rather than
  // letting them fail silently on every future delivery.
  try {
    encryptPayload(Buffer.alloc(0), keys);
  } catch {
    return { error: "Invalid push subscription." };
  }

  const userId = session.user.id;
  const userAgent = (await headers()).get("user-agent")?.slice(0, 300) ?? null;

  try {
    const saved = await prisma.$transaction(async (tx) => {
      // Serialize one user's saves so the cap check and the insert are atomic.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

      // Re-saving an existing endpoint is not a new device, so don't count it.
      const others = await tx.pushSubscription.count({
        where: { userId, endpoint: { not: endpoint } },
      });
      if (others >= MAX_PUSH_SUBSCRIPTIONS_PER_USER) return false;

      // An endpoint identifies one browser profile. If it's already registered
      // (e.g. someone signed in to a different account in the same browser), it
      // now belongs to whoever is signed in.
      await tx.pushSubscription.upsert({
        where: { endpoint },
        create: { userId, endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent },
        update: { userId, p256dh: keys.p256dh, auth: keys.auth, userAgent },
      });
      return true;
    });

    if (!saved) {
      return {
        error: `You can enable push on at most ${MAX_PUSH_SUBSCRIPTIONS_PER_USER} devices.`,
      };
    }
  } catch (error) {
    log.error({ error, userId }, "Failed to save push subscription");
    return { error: "Could not enable push notifications. Please try again." };
  }
  return undefined;
}

/** Remove this browser's subscription (only if it belongs to the signed-in user). */
export async function removePushSubscription(endpoint: string): Promise<ActionResult> {
  const log = logger.child({ function: "removePushSubscription", module: "push" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in." };

  try {
    // Scoped by userId: a no-op for someone else's subscription.
    await prisma.pushSubscription.deleteMany({
      where: { endpoint, userId: session.user.id },
    });
  } catch (error) {
    log.error({ error, userId: session.user.id }, "Failed to remove push subscription");
    return { error: "Could not turn off push notifications. Please try again." };
  }
  return undefined;
}
