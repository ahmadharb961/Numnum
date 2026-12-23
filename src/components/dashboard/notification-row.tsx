"use client";

import { useState, type ReactNode } from "react";
import { useLinkStatus } from "next/link";
import { Loader2 } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { markNotificationRead } from "./notification-read";

/**
 * A notification in the list. Tapping it opens its page straight away (it loads ahead, like the sidebar links) and
 * marks it read in the background; the dot goes at once, the bell's count follows once the page is open.
 */
export function NotificationRow({ id, unread, href, children }: { id: string; unread: boolean; href: string | null; children: ReactNode }) {
  const router = useRouter();
  const [read, setRead] = useState(!unread);

  function markRead() {
    if (read) return;
    setRead(true);
    const done = markNotificationRead(id);
    // With a page to open, that page refreshes once this is done (see BackToNotifications);
    // refreshing here would interrupt the page change.
    if (!href) void done.then(() => router.refresh());
  }

  const className = cn("flex w-full gap-3 p-4 text-start transition", !read && "bg-brand-50/40", href && "hover:bg-black/[0.02]");
  const body = (
    <>
      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", read ? "bg-transparent" : "bg-brand-500")} />
      {children}
    </>
  );
  return href ? (
    <Link
      href={href}
      onClick={markRead}
      className={className}
      data-testid="notification-row"
      data-unread={!read}
    >
      {body}
      <Opening />
    </Link>
  ) : (
    <button type="button" onClick={markRead} className={className} data-testid="notification-row" data-unread={!read}>
      {body}
    </button>
  );
}

/** A spinner on the tapped notification while its page loads, so the tap is seen at once. */
function Opening() {
  const { pending } = useLinkStatus();
  return pending ? <Loader2 className="mt-1 h-5 w-5 shrink-0 animate-spin text-brand-500" aria-label="Opening" /> : null;
}
