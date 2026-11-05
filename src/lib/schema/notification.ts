// Notification types the app creates. The UI can switch on this later (icons,
// deep links); today only reminders produce notifications.
export const NOTIFICATION_TYPES = ["reminder"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** How many notifications one listing call returns (newest first). */
export const NOTIFICATION_LIST_LIMIT = 50;

/** The serializable shape returned to the client (Dates rendered as ISO strings). */
export type NotificationDTO = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  /** null = unread */
  readAt: string | null;
  createdAt: string;
};

export type NotificationList = {
  items: NotificationDTO[];
  /** Total unread, which can exceed `items.length` when the list is capped. */
  unreadCount: number;
};
