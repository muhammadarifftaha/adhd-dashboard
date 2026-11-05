import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";

import { getVapidConfig } from "./config";
import { isAllowedPushEndpoint } from "./endpoints";
import { sendWebPush, type PushSendOptions } from "./send";

export type PushNotification = { id: string; title: string; body: string | null };

export type PushDeliveryResult = {
  /** Accepted by the push service. */
  sent: number;
  /** Subscriptions deleted because the push service said they're gone (or are no longer allowed). */
  pruned: number;
  /** Rejected or unreachable this time. The in-app notification still exists. */
  failed: number;
};

// Keep well under the 3993-byte push limit even for multi-byte text.
const clip = (text: string, max: number) => Array.from(text).slice(0, max).join("");

/**
 * The JSON the service worker (public/sw.js) receives. `id` doubles as the
 * notification `tag`, so a push and the in-tab notification for the same item
 * collapse into one.
 */
function buildPayload(notification: PushNotification): string {
  return JSON.stringify({
    id: notification.id,
    title: clip(notification.title, 200),
    body: notification.body ? clip(notification.body, 500) : undefined,
    url: "/?notifications=1",
  });
}

/**
 * Best-effort: push `notification` to every device the user has subscribed.
 * Never throws; delivery trouble is logged and reported in the result. The
 * in-app notification is the source of truth, push is an extra route to it.
 */
export async function pushNotificationToUser(
  userId: string,
  notification: PushNotification,
  options: Pick<PushSendOptions, "fetchImpl" | "timeoutMs"> = {},
): Promise<PushDeliveryResult> {
  const log = logger.child({ function: "pushNotificationToUser", module: "push" });
  const result: PushDeliveryResult = { sent: 0, pruned: 0, failed: 0 };

  let vapid;
  try {
    vapid = getVapidConfig();
  } catch (error) {
    log.error({ error }, "Web push is misconfigured; skipping push delivery");
    return result;
  }
  if (!vapid) return result; // push isn't set up on this server

  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subscriptions.length === 0) return result;

  const payload = buildPayload(notification);
  const prune = (id: string) =>
    prisma.pushSubscription.deleteMany({ where: { id } }).catch((error) =>
      log.error({ error, subscriptionId: id }, "Failed to delete push subscription"),
    );

  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        // Re-checked at send time, not only at save time: the row is the thing
        // we'd POST to, so it must still pass even if the allowlist changed.
        if (!isAllowedPushEndpoint(subscription.endpoint)) {
          await prune(subscription.id);
          result.pruned++;
          return;
        }

        const outcome = await sendWebPush(subscription, payload, vapid, options);
        if (outcome.gone) {
          await prune(subscription.id);
          result.pruned++;
        } else if (outcome.ok) {
          await prisma.pushSubscription
            .update({ where: { id: subscription.id }, data: { lastSuccessAt: new Date() } })
            .catch(() => undefined); // bookkeeping only
          result.sent++;
        } else {
          log.warn(
            { subscriptionId: subscription.id, status: outcome.status },
            "Push service rejected the message",
          );
          result.failed++;
        }
      } catch (error) {
        log.error({ error, subscriptionId: subscription.id }, "Failed to deliver push message");
        result.failed++;
      }
    }),
  );

  return result;
}
