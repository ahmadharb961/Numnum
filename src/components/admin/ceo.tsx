"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useT } from "@/i18n/client";
import { Globe, Smartphone, Users, ChefHat, Radio } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

// Owner overview: live strip, day-by-day charts (tap a bar to see that day), and the day picker.

const ORANGE = "#e76624";
const fmtDay = (d: string, long = false, locale = "en") =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale === "ar" ? "ar-LB" : "en-GB", long ? { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" });

function useGo() {
  const router = useRouter();
  const sp = useSearchParams();
  const pathname = usePathname();
  return (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) q.delete(k);
      else q.set(k, v);
    }
    router.push(`${pathname}?${q.toString()}`, { scroll: false });
  };
}

export function DayPicker({ day, today, className }: { day: string; today: string; className?: string }) {
  const go = useGo();
  const t = useT();
  return (
    <label className={`flex h-10 items-center gap-2 rounded-xl border border-[var(--c-line)] bg-[var(--c-soft)] px-3 text-sm text-[var(--c-text2)] ${className ?? ""}`}>
      <span className="text-[var(--c-muted)]">{t("Day")}</span>
      <input
        type="date"
        value={day}
        max={today}
        onChange={(e) => e.target.value && go({ day: e.target.value === today ? null : e.target.value })}
        className="min-w-0 flex-1 bg-transparent font-semibold text-[var(--c-text)] outline-none"
        data-testid="ceo-day"
      />
    </label>
  );
}

export type BarPoint = { day: string; value: number; lines: string[] };

/** One series per day. Hover shows the details; tapping a bar opens that day at the top of the page. */
export function DailyBars({ points, kind, selected, height = 220, currency = "USD" }: { points: BarPoint[]; kind: "money" | "count"; selected?: string; height?: number; currency?: string }) {
  const go = useGo();
  const t = useT();
  const locale = useLocale();
  const [hover, setHover] = useState<number | null>(null);
  const W = 720;
  const H = height;
  const pad = { l: 46, r: 8, t: 12, b: 26 };
  const max = Math.max(1, ...points.map((p) => p.value));
  const nice = useMemo(() => {
    const raw = max / 3;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
    return { step, top: step * 3 };
  }, [max]);
  const fmt = (v: number) => {
    if (kind !== "money") return String(Math.round(v));
    const major = currency === "LBP" ? v : v / 100;
    const n = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(major);
    return currency === "LBP" ? n : `$${n}`;
  };
  const n = points.length;
  const slot = (W - pad.l - pad.r) / n;
  const bw = Math.max(3, Math.min(22, slot - 2));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / nice.top);
  const every = Math.ceil(n / 8);
  const h = hover != null ? points[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" onMouseLeave={() => setHover(null)}>
        {[0, 1, 2, 3].map((i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(nice.step * i)} y2={y(nice.step * i)} style={{ stroke: "var(--c-grid)" }} />
            <text x={pad.l - 8} y={y(nice.step * i) + 4} textAnchor="end" fontSize="11" style={{ fill: "var(--c-axis)" }}>
              {fmt(nice.step * i)}
            </text>
          </g>
        ))}
        {points.map((p, i) => {
          const x = pad.l + slot * i + (slot - bw) / 2;
          const top = y(p.value);
          const hgt = Math.max(p.value > 0 ? 2 : 0, H - pad.b - top);
          const dim = (selected && p.day !== selected) || (hover != null && hover !== i);
          return (
            <g key={p.day}>
              {hover === i && <rect x={pad.l + slot * i} y={pad.t} width={slot} height={H - pad.t - pad.b} style={{ fill: "var(--c-soft)" }} />}
              {hgt > 0 && <path d={`M${x},${H - pad.b} V${top + Math.min(4, hgt)} Q${x},${top} ${x + Math.min(4, bw / 2)},${top} H${x + bw - Math.min(4, bw / 2)} Q${x + bw},${top} ${x + bw},${top + Math.min(4, hgt)} V${H - pad.b} Z`} fill={ORANGE} opacity={dim ? 0.45 : 1} />}
              {i % every === 0 && (
                <text x={pad.l + slot * i + slot / 2} y={H - 8} textAnchor="middle" fontSize="11" style={{ fill: "var(--c-axis)" }}>
                  {fmtDay(p.day, false, locale)}
                </text>
              )}
              <rect
                x={pad.l + slot * i}
                y={pad.t}
                width={slot}
                height={H - pad.t}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHover(i)}
                onClick={() => go({ day: p.day })}
              />
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} style={{ stroke: "var(--c-axisline)" }} />
      </svg>
      {h && hover != null && (
        <div
          className="pointer-events-none absolute top-1 z-10 min-w-40 rounded-xl border border-white/10 bg-[#0c0a09]/95 px-3 py-2 text-xs text-white shadow-xl"
          style={{ left: `${Math.min(78, Math.max(2, ((pad.l + slot * hover) / W) * 100 - 8))}%` }}
        >
          <div className="font-bold">{fmtDay(h.day, true, locale)}</div>
          {h.lines.map((l) => (
            <div key={l} className="text-white/75">
              {l}
            </div>
          ))}
          <div className="mt-1 text-[10px] text-white/60">{t("Tap to open this day")}</div>
        </div>
      )}
    </div>
  );
}

type Live = {
  live: { now: number; web: number; ios: number; android: number; loggedIn: number; topPages: { label: string; n: number }[]; todayVisitors: number; todayNew: number };
  today: { commissionCents: number; gmvCents: number; orders: number; adCents: number };
  activeOrders: number;
  latest: { id: string; reference: string; status: string; totalCents: number; currency: string; createdAt: string; restaurant: string; fulfillment: string }[];
  at: string;
};

const STATUS: Record<string, string> = {
  PLACED: "New", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", READY_FOR_PICKUP: "Ready", COMPLETED: "Completed", REJECTED: "Rejected", CANCELED: "Canceled", FAILED: "Failed",
};
const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
};

/** Refreshes every 10 s: who is on numnum right now, orders in kitchens, today's money, latest orders. */
export function LivePanel() {
  const [d, setD] = useState<Live | null>(null);
  useEffect(() => {
    let stop = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/admin/live", { cache: "no-store" });
        if (r.ok && !stop) setD(await r.json());
      } catch {}
    };
    void load();
    const t = setInterval(load, 10_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  const l = d?.live;
  return (
    <div className="grid gap-3 lg:grid-cols-3" data-testid="live-panel">
      <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
          </span>
          Live now
        </div>
        <div className="mt-2 flex items-end gap-2">
          <span className="text-5xl font-black tabular-nums" data-testid="live-now">{l ? l.now : "–"}</span>
          <span className="pb-1.5 text-sm text-[var(--c-muted)]">people on numnum</span>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          {[
            { k: "Website", v: l?.web, Icon: Globe },
            { k: "iPhone app", v: l?.ios, Icon: Smartphone },
            { k: "Android app", v: l?.android, Icon: Smartphone },
          ].map(({ k, v, Icon }) => (
            <div key={k} className="rounded-xl bg-[var(--c-soft)] px-2 py-2">
              <Icon className="mx-auto h-4 w-4 text-[var(--c-muted)]" />
              <div className="mt-1 text-lg font-extrabold tabular-nums">{v ?? "–"}</div>
              <div className="text-[11px] text-[var(--c-muted)]">{k}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex justify-between text-xs text-[var(--c-muted)]">
          <span>
            <Users className="me-1 inline h-3.5 w-3.5" />
            {l ? `${l.loggedIn} logged in` : "–"}
          </span>
          <span>{l ? `${l.todayVisitors} visitors today · ${l.todayNew} new` : ""}</span>
        </div>
      </div>
      <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
        <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">What they&apos;re looking at</div>
        {l && l.topPages.length ? (
          <ul className="mt-3 space-y-2">
            {l.topPages.map((p) => (
              <li key={p.label} className="text-sm">
                <div className="flex justify-between gap-2">
                  <span className="truncate">{p.label}</span>
                  <span className="font-bold tabular-nums">{p.n}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-[var(--c-soft2)]">
                  <div className="h-1.5 rounded-full" style={{ width: `${(p.n / Math.max(1, l.now)) * 100}%`, background: ORANGE }} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--c-muted)]">{l ? "Nobody on numnum this minute." : "Loading…"}</p>
        )}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-[var(--c-soft)] p-3">
            <ChefHat className="h-4 w-4 text-[var(--c-muted)]" />
            <div className="mt-1 text-xl font-extrabold tabular-nums">{d ? d.activeOrders : "–"}</div>
            <div className="text-[11px] text-[var(--c-muted)]">orders in kitchens now</div>
          </div>
          <div className="rounded-xl bg-[var(--c-soft)] p-3">
            <Radio className="h-4 w-4 text-[var(--c-muted)]" />
            <div className="mt-1 text-xl font-extrabold tabular-nums">{d ? formatMoney(d.today.commissionCents) : "–"}</div>
            <div className="text-[11px] text-[var(--c-muted)]">commission today · {d ? d.today.orders : "–"} orders</div>
          </div>
        </div>
      </div>
      <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
        <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">Latest orders</div>
        <ul className="mt-3 divide-y divide-[var(--c-line)]">
          {(d?.latest ?? []).map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <div className="truncate font-semibold">{o.restaurant}</div>
                <div className="text-[11px] text-[var(--c-muted)]">
                  #{o.reference} · {o.fulfillment === "DELIVERY" ? "Delivery" : "Pickup"} · {ago(o.createdAt)}
                </div>
              </div>
              <div className="text-end">
                <div className="font-bold tabular-nums">{formatMoney(o.totalCents, o.currency)}</div>
                <div className={cn("text-[11px]", o.status === "COMPLETED" ? "text-[var(--c-up)]" : ["REJECTED", "CANCELED", "FAILED"].includes(o.status) ? "text-[var(--c-down)]" : "text-[var(--c-info)]")}>
                  {STATUS[o.status] ?? o.status}
                </div>
              </div>
            </li>
          ))}
          {d && !d.latest.length && <li className="py-2 text-sm text-[var(--c-muted)]">No orders yet.</li>}
        </ul>
      </div>
    </div>
  );
}
