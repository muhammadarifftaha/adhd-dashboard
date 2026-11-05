"use client";

import { useState } from "react";
import { formatDistanceToNow, parseISO } from "date-fns";
import {
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  CheckCheckIcon,
  Trash2Icon,
} from "lucide-react";

import { Button } from "@components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@components/ui/sheet";
import { useNotifications } from "@hooks/use-notifications";
import { cn } from "@lib/utils";

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const {
    items,
    unreadCount,
    loaded,
    permission,
    requestPermission,
    markRead,
    markAllRead,
    clearAll,
  } = useNotifications({
    // Clicking the native browser notification brings the user to the sheet.
    onBrowserNotificationClick: () => setOpen(true),
  });

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="relative"
        onClick={() => setOpen(true)}
        aria-label={
          unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"
        }
      >
        <BellIcon />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-medium text-white"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </Button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="gap-0">
          <SheetHeader className="border-b pr-12">
            <SheetTitle>Notifications</SheetTitle>
            <SheetDescription>
              {unreadCount > 0 ? `${unreadCount} unread` : "You're all caught up"}
            </SheetDescription>
          </SheetHeader>

          {permission === "default" && (
            <div className="mx-4 mt-3 flex items-center gap-3 rounded-lg border bg-muted/40 p-3">
              <BellRingIcon className="size-4 shrink-0 text-muted-foreground" />
              <p className="flex-1 text-xs text-muted-foreground">
                Get a desktop alert when a reminder goes off.
              </p>
              <Button type="button" size="sm" onClick={() => void requestPermission()}>
                Enable
              </Button>
            </div>
          )}
          {permission === "denied" && (
            <p className="mx-4 mt-3 text-xs text-muted-foreground">
              Desktop alerts are blocked for this site. Allow notifications in your
              browser&apos;s site settings to get them.
            </p>
          )}
          {permission === "granted" && (
            <p className="mx-4 mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
              <BellRingIcon className="size-3.5" />
              Desktop alerts are on.
            </p>
          )}

          {items.length > 0 && (
            <div className="flex items-center justify-between px-4 py-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void markAllRead()}
                disabled={unreadCount === 0}
              >
                <CheckCheckIcon />
                Mark all read
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => void clearAll()}>
                <Trash2Icon />
                Clear all
              </Button>
            </div>
          )}

          {loaded && items.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground">
              <BellOffIcon className="size-6" />
              No notifications yet
            </div>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto border-t">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void markRead(item.id)}
                    className="flex w-full gap-3 border-b px-4 py-3 text-left hover:bg-muted/50"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-1.5 size-2 shrink-0 rounded-full",
                        item.readAt ? "bg-transparent" : "bg-primary",
                      )}
                    />
                    <span className="min-w-0 flex-1">
                      {!item.readAt && <span className="sr-only">Unread: </span>}
                      <span
                        className={cn(
                          "block truncate",
                          item.readAt ? "text-muted-foreground" : "font-medium",
                        )}
                      >
                        {item.title}
                      </span>
                      {item.body && (
                        <span className="block text-muted-foreground">{item.body}</span>
                      )}
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {formatDistanceToNow(parseISO(item.createdAt), { addSuffix: true })}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
