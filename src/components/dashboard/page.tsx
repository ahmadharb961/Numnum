"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import Link from "@/components/link";
import { useT } from "@/i18n/client";
import { FROM_NOTIFICATIONS } from "@/lib/notification-link";
import { takePendingNotificationRead } from "./notification-read";

const tr = (t: (s: string) => string, n: React.ReactNode) => (typeof n === "string" ? t(n) : n);

export function DashPage({ title, description, actions, children }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  const t = useT();
  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-5 lg:px-8 lg:pt-8">
      <Suspense>
        <BackToNotifications />
      </Suspense>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-black tracking-tight">{t(title)}</h1>
          {description && <div className="mt-1 text-sm text-ink-muted">{tr(t, description)}</div>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Section({ title, description, children, actions, id }: { title: string; description?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode; id?: string }) {
  const t = useT();
  return (
    <section id={id} className="card mb-5 min-w-0 scroll-mt-20 p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold">{t(title)}</h2>
          {description && <div className="mt-0.5 text-sm text-ink-muted">{tr(t, description)}</div>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Pages opened from a notification get a way back to the list. */
function BackToNotifications() {
  const t = useT();
  const router = useRouter();
  const fromNotifications = useSearchParams().get("from") === FROM_NOTIFICATIONS;
  useEffect(() => {
    if (fromNotifications) void takePendingNotificationRead()?.then(() => router.refresh());
  }, [fromNotifications, router]);
  if (!fromNotifications) return null;
  return (
    <Link href="/dashboard/notifications" className="-ms-1 mb-2 inline-flex items-center gap-1 rounded-full px-1 py-1 text-sm font-semibold text-brand-600" data-testid="back-to-notifications">
      <ArrowLeft className="h-4 w-4 rtl:rotate-180" /> {t("Notifications")}
    </Link>
  );
}
