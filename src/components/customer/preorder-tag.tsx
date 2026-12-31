"use client";

import { CalendarClock } from "lucide-react";
import { noticeText } from "@/lib/preorder";
import { useT } from "@/i18n/client";

/** "Pre-order · 24h notice": on dishes that are ordered ahead. */
export function PreorderTag({ hours }: { hours: number }) {
  const t = useT();
  const n = noticeText(hours);
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-extrabold text-amber-900" data-testid="preorder-tag">
      <CalendarClock className="h-3.5 w-3.5" />
      {t("Pre-order · {time} notice", { time: t(n.k, n.v) })}
    </span>
  );
}
