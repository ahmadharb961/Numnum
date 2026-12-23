"use client";

import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { useT } from "@/i18n/client";
import type { AdRow } from "@/components/ads-manager";

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "–");

/** An ad's results, like Instagram's ad insights: people reached, engagement, orders, and day by day. */
export function AdInsights({ ad }: { ad: AdRow }) {
  const t = useT();
  const max = Math.max(1, ...ad.days.map((d) => d.views));
  const costPerOrder = ad.orders > 0 && ad.priceCents > 0 ? formatMoney(Math.round(ad.priceCents / ad.orders)) : "–";
  const roas = ad.priceCents > 0 ? `${(ad.salesCents / ad.priceCents).toFixed(1)}×` : "–";
  const tiles: [string, string, string][] = [
    [t("People reached"), ad.reach.toLocaleString(), t("Different people who saw it")],
    [t("Views"), ad.views.toLocaleString(), t("{n} per person", { n: ad.reach ? (ad.views / ad.reach).toFixed(1) : "0" })],
    [t("Watched fully"), pct(ad.completes, ad.views), t("{n} full watches", { n: ad.completes })],
    [t("Tap rate"), pct(ad.taps, ad.views), t("{n} taps", { n: ad.taps })],
    [t("Orders"), ad.orders.toLocaleString(), t("{n} of taps ordered", { n: pct(ad.orders, ad.taps) })],
    [t("Sales"), formatMoney(ad.salesCents), t("From people who tapped the ad")],
    [t("Cost per order"), costPerOrder, t("Ad price ÷ orders")],
    [t("Return on ad"), roas, t("Sales ÷ ad price")],
  ];
  return (
    <div className="mt-3 space-y-4 rounded-2xl bg-cream p-4" data-testid="ad-insights">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map(([k, v, sub]) => (
          <div key={k} className="rounded-xl bg-white p-3">
            <p className="text-xs font-semibold text-ink-muted">{k}</p>
            <p className="text-xl font-black">{v}</p>
            <p className="text-[11px] leading-tight text-ink-muted">{sub}</p>
          </div>
        ))}
      </div>
      {ad.days.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-extrabold">{t("Day by day")}</p>
          <ul className="space-y-1.5">
            {ad.days.map((d) => (
              <li key={d.day} className="grid grid-cols-[70px_1fr_auto] items-center gap-2 text-xs">
                <span className="font-semibold text-ink-soft">{formatDate(`${d.day}T12:00:00Z`, { day: "numeric", month: "short" })}</span>
                <span className="h-4 overflow-hidden rounded bg-white">
                  <span className="block h-full rounded bg-brand-500" style={{ width: `${(d.views / max) * 100}%` }} />
                </span>
                <span className="whitespace-nowrap text-ink-muted">{t("{v} views · {t} taps · {o} orders", { v: d.views, t: d.taps, o: d.orders })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[11px] text-ink-muted">{t("Orders count when someone taps the ad and orders from you within 24 hours on the same phone.")}</p>
    </div>
  );
}
