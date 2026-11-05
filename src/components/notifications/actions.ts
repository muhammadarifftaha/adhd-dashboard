"use server";

import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { Notification } from "@/generated/prisma/client";
import {
  NOTIFICATION_LIST_LIMIT,
  type NotificationDTO,
  type NotificationList,
} from "@/lib/schema/notification";

function toDTO(notification: Notification): NotificationDTO {
  return {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    readAt: notification.readAt?.toISOString() ?? null,
    createdAt: notification.createdAt.toISOString(),
  };
}

const EMPTY: NotificationList = { items: [], unreadCount: 0 };

/** The signed-in user's newest notifications plus their total unread count. */
export async function listNotifications(): Promise<NotificationList> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return EMPTY;

  const userId = session.user.id;
  const [items, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: NOTIFICATION_LIST_LIMIT,
    }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);

  return { items: items.map(toDTO), unreadCount };
}

type ActionResult = { error: string } | undefined;

export async function markNotificationRead(id: string): Promise<ActionResult> {
  const log = logger.child({ function: "markNotificationRead", module: "notifications" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in." };

  try {
    // Scoped by userId: a no-op (not an error) for someone else's notification.
    await prisma.notification.updateMany({
      where: { id, userId: session.user.id, readAt: null },
      data: { readAt: new Date() },
    });
  } catch (error) {
    log.error({ error, userId: session.user.id, id }, "Failed to mark notification read");
    return { error: "Could not update the notification." };
  }
  return undefined;
}

export async function markAllNotificationsRead(): Promise<ActionResult> {
  const log = logger.child({ function: "markAllNotificationsRead", module: "notifications" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in." };

  try {
    await prisma.notification.updateMany({
      where: { userId: session.user.id, readAt: null },
      data: { readAt: new Date() },
    });
  } catch (error) {
    log.error({ error, userId: session.user.id }, "Failed to mark all notifications read");
    return { error: "Could not update your notifications." };
  }
  return undefined;
}

/** Delete all of the signed-in user's notifications. */
export async function clearNotifications(): Promise<ActionResult> {
  const log = logger.child({ function: "clearNotifications", module: "notifications" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in." };

  try {
    await prisma.notification.deleteMany({ where: { userId: session.user.id } });
  } catch (error) {
    log.error({ error, userId: session.user.id }, "Failed to clear notifications");
    return { error: "Could not clear your notifications." };
  }
  return undefined;
}
