"use client";

import { useEffect, useState } from "react";
import Link from "@/components/link";
import { Bike, ChefHat, Clock, Eye, PlayCircle } from "lucide-react";
import { useT } from "@/i18n/client";
import { formatMoney } from "@/lib/money";

type Live = {
  onPage: number;
  watching: number;
  waiting: number;
  kitchen: number;
  onTheWay: number;
  latest: { id: string; reference: string; status: string; totalCents: number; currency: string; createdAt: string; fulfillment: string; customerName: string }[];
};

const STATUS: Record<string, string> = {
  PLACED: "New",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "On the way",
  READY_FOR_PICKUP: "Ready for pickup",
  COMPLETED: "Completed",
  REJECTED: "Rejected",
  CANCELED: "Canceled",
  FAILED: "Not delivered",
};
const TONE: Record<string, string> = { COMPLETED: "text-[var(--c-up)]", REJECTED: "text-[var(--c-down)]", CANCELED: "text-[var(--c-down)]", FAILED: "text-[var(--c-down)]", PLACED: "text-[var(--c-accent)]" };

/** Refreshes every 10 s: people on the restaurant's page or watching its reels, and its open orders. */
export function RestoLivePanel({ initial }: { initial: Live }) {
  const t = useT();
  const [d, setD] = useState<Live>(initial);
  useEffect(() => {
    let stop = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/dashboard/live", { cache: "no-store" });
        if (r.ok && !stop) setD(await r.json());
      } catch {}
    };
    const iv = setInterval(load, 10_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      stop = true;
      clearInterval(iv);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  const ago = (iso: string) => {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    return s < 60 ? t("just now") : s < 3600 ? t("{n} min ago", { n: Math.floor(s / 60) }) : s < 86400 ? t("{n} h ago", { n: Math.floor(s / 3600) }) : t("{n} d ago", { n: Math.floor(s / 86400) });
  };
  const tiles = [
    { k: "Waiting to accept", v: d.waiting, Icon: Clock, hot: d.waiting > 0 },
    { k: "In the kitchen", v: d.kitchen, Icon: ChefHat, hot: false },
    { k: "On the way / ready", v: d.onTheWay, Icon: Bike, hot: false },
  ];
  return (
    <div className="grid gap-3 lg:grid-cols-3" data-testid="resto-live">
      <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
          </span>
          {t("Live now")}
        </div>
        <div className="mt-2 flex items-end gap-2">
          <span className="text-5xl font-black tabular-nums" data-testid="resto-live-now">{d.onPage}</span>
          <span className="pb-1.5 text-sm text-[var(--c-muted)]">{t("people on your page and dishes now")}</span>
        </div>
        <div className="mt-4 flex items-center gap-3 rounded-xl bg-[var(--c-soft)] px-3 py-2.5 text-sm">
          <PlayCircle className="h-5 w-5 shrink-0 text-[var(--c-accent)]" />
          <span>
            <b className="tabular-nums">{d.watching}</b> {t("watching your reels in the last 2 minutes")}
          </span>
        </div>
      </div>
      <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
        <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{t("Orders right now")}</div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {tiles.map(({ k, v, Icon, hot }) => (
            <Link key={k} href="/dashboard/orders" className={`rounded-xl p-3 ${hot ? "bg-[#d93d0b] text-white" : "bg-[var(--c-soft)]"}`}>
              <Icon className={`h-4 w-4 ${hot ? "text-white" : "text-[var(--c-muted)]"}`} />
              <div className="mt-1 text-2xl font-extrabold tabular-nums">{v}</div>
              <div className={`text-[11px] leading-tight ${hot ? "text-white" : "text-[var(--c-muted)]"}`}>{t(k)}</div>
            </Link>
          ))}
        </div>
        <Link href="/dashboard/orders" className="mt-4 inline-flex items-center gap-1 text-sm font-bold text-[var(--c-accent)]">
          <Eye className="h-4 w-4" />
          {t("Open orders")}
        </Link>
      </div>
      <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
        <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{t("Latest orders")}</div>
        {d.latest.length ? (
          <ul className="mt-2 divide-y divide-[var(--c-line)]">
            {d.latest.map((o) => (
              <li key={o.id}>
                <Link href={`/dashboard/orders?ref=${o.reference}`} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{o.customerName}</span>
                    <span className="block text-xs text-[var(--c-muted)]">
                      {t(o.fulfillment === "DELIVERY" ? "Delivery" : "Pickup")} · {ago(o.createdAt)}
                    </span>
                  </span>
                  <span className="shrink-0 text-end">
                    <span className="block font-bold tabular-nums">{formatMoney(o.totalCents, o.currency)}</span>
                    <span className={`block text-xs font-semibold ${TONE[o.status] ?? "text-[var(--c-info)]"}`}>{t(STATUS[o.status] ?? o.status)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--c-muted)]">{t("No orders yet.")}</p>
        )}
      </div>
    </div>
  );
}
