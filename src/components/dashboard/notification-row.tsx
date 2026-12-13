"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * A notification in the list. Tapping it opens its page straight away (fully prefetched, like the sidebar) and
 * marks it read in the background; the dot goes at once, the bell's count follows a moment later.
 */
export function NotificationRow({ id, unread, href, children }: { id: string; unread: boolean; href: string | null; children: ReactNode }) {
  const router = useRouter();
  const [read, setRead] = useState(!unread);

  function markRead() {
    if (read) return;
    setRead(true);
    void fetch(`/api/dashboard/notifications/${encodeURIComponent(id)}/read`, { method: "POST", keepalive: true })
      .then(() => router.refresh())
      .catch(() => {});
  }

  const className = cn("flex w-full gap-3 p-4 text-start transition", !read && "bg-brand-50/40", href && "hover:bg-black/[0.02]");
  const body = (
    <>
      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", read ? "bg-transparent" : "bg-brand-500")} />
      {children}
    </>
  );
  return href ? (
    <Link href={href} prefetch onClick={markRead} className={className} data-testid="notification-row" data-unread={!read}>
      {body}
    </Link>
  ) : (
    <button type="button" onClick={markRead} className={className} data-testid="notification-row" data-unread={!read}>
      {body}
    </button>
  );
}
