"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { openNotificationAction } from "@/actions/restaurant";
import { fromNotifications } from "@/lib/notification-link";
import { cn } from "@/lib/utils";

/** A notification in the list: tapping it marks it read right away, then opens its page (if it has one). */
export function NotificationRow({ id, unread, hasLink, children }: { id: string; unread: boolean; hasLink: boolean; children: ReactNode }) {
  const router = useRouter();
  const [read, setRead] = useState(!unread);
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      data-testid="notification-row"
      data-unread={!read}
      disabled={pending}
      onClick={() =>
        start(async () => {
          setRead(true);
          const res = await openNotificationAction(id);
          if (res.ok && res.data?.link) router.push(fromNotifications(res.data.link));
          else router.refresh();
        })
      }
      className={cn("flex w-full gap-3 p-4 text-start transition", !read && "bg-brand-50/40", hasLink && "hover:bg-black/[0.02]", pending && "opacity-70")}
    >
      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", read ? "bg-transparent" : "bg-brand-500")} />
      {children}
    </button>
  );
}
