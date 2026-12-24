"use client";

import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { goUp } from "@/components/back-button";
import { useT } from "@/i18n/client";

/** Where Back goes when there's no previous numnum screen in this tab: one level up. */
export function parentPath(pathname: string) {
  const parts = pathname.split("/").filter(Boolean);
  const home = parts[0] === "admin" ? "/admin" : "/dashboard";
  if (parts.length <= 2) return home;
  if (parts[1] === "menu") return "/dashboard/menu"; // menu/items/123, menu/import, menu/photos
  return "/" + parts.slice(0, -1).join("/");
}

/**
 * Back on every dashboard screen except the home: returns to the exact previous screen, like the
 * phone's back. Opened from a notification, a shared link or a reload, it goes up one level instead
 * of leaving the dashboard.
 */
export function BackButton() {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  if (pathname === "/dashboard" || pathname === "/admin") return null;
  return (
    <button type="button" onClick={() => goUp(router, pathname, parentPath(pathname))} className="-ms-1 mb-2 inline-flex h-9 items-center gap-1 rounded-full px-1 text-sm font-semibold text-brand-600 active:opacity-60" data-testid="dash-back">
      <ArrowLeft className="h-4 w-4 rtl:rotate-180" /> {t("Back")}
    </button>
  );
}
