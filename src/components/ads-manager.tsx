"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Clapperboard, Megaphone, Smartphone, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, Badge, EmptyState } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { AD_PLACEMENTS, MAX_AD_DAYS, PLACEMENT_INFO, addDays, quoteAd, type AdPlacementName, type AdPrices } from "@/lib/ads";
import { formatMoney } from "@/lib/money";
import { cn, formatDate } from "@/lib/utils";
import { useT } from "@/i18n/client";
import { adStateAction, adminCreateAdAction, approveAdAction, cancelAdRequestAction, confirmAdPaymentAction, rejectAdAction, requestAdAction, saveAdPricesAction, submitAdPaymentAction } from "@/actions/ads";
import { AdInsights } from "@/components/ad-insights";

export type AdReel = { id: string; posterUrl: string | null; dish: string };
export type AdRow = {
  id: string;
  restaurant: string;
  placement: AdPlacementName;
  reel: AdReel | null;
  startDate: string;
  endDate: string;
  radiusKm: number | null;
  priceCents: number;
  status: "REQUESTED" | "AWAITING_PAYMENT" | "APPROVED" | "PAUSED" | "REJECTED" | "CANCELED";
  rejectReason: string | null;
  views: number;
  completes: number;
  taps: number;
  orders: number;
  salesCents: number;
  reach: number;
  days: { day: string; views: number; reach: number; completes: number; taps: number; orders: number; salesCents: number }[];
  paymentSubmittedAt: string | null;
  paymentRef: string | null;
};

export const PLACEMENT_ICON = { APP_OPEN: Smartphone, FEED: Clapperboard, RESTAURANTS_TOP: Star } as const;

function runState(a: AdRow, now = Date.now()): { label: string; tone: "green" | "amber" | "gray" | "red" | "blue" | "purple" } {
  if (a.status === "REQUESTED") return { label: "Waiting for approval", tone: "amber" };
  if (a.status === "AWAITING_PAYMENT") return a.paymentSubmittedAt ? { label: "Payment sent: being confirmed", tone: "blue" } : { label: "Approved: waiting for payment", tone: "amber" };
  if (a.status === "REJECTED") return { label: "Not approved", tone: "red" };
  if (a.status === "CANCELED") return { label: "Stopped", tone: "gray" };
  if (a.status === "PAUSED") return { label: "Paused", tone: "amber" };
  if (Date.parse(a.endDate) < now) return { label: "Ended", tone: "gray" };
  if (Date.parse(a.startDate) > now) return { label: "Scheduled", tone: "blue" };
  return { label: "Running now", tone: "green" };
}

/** The booking form: a restaurant's request, or numnum booking for a restaurant (admin). */
export function AdBookingForm({
  prices,
  today,
  booked,
  reels,
  restaurants,
}: {
  prices: AdPrices;
  today: string;
  booked: { from: string; to: string }[];
  /** Restaurant mode: its own published reels. */
  reels?: AdReel[];
  /** Admin mode: every restaurant and its reels. */
  restaurants?: { id: string; name: string; reels: AdReel[] }[];
}) {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const admin = !!restaurants;
  const [pending, start] = useTransition();
  const [placement, setPlacement] = useState<AdPlacementName>("FEED");
  const [restaurantId, setRestaurantId] = useState("");
  const [reelId, setReelId] = useState("");
  const [startDay, setStartDay] = useState(addDays(today, 1));
  const [days, setDays] = useState(1);
  const [radius, setRadius] = useState("");
  const [price, setPrice] = useState("");
  const [paid, setPaid] = useState(false);
  const [error, setError] = useState<{ text: string; field?: string } | null>(null);
  const myReels = admin ? restaurants!.find((r) => r.id === restaurantId)?.reels ?? [] : reels ?? [];
  const needsReel = PLACEMENT_INFO[placement].needsReel;
  const q = quoteAd(prices, placement, days);

  function submit() {
    setError(null);
    const input = { placement, reelId: needsReel ? reelId : null, startDay, days, radiusKm: radius ? Number(radius) : null };
    start(async () => {
      const r = admin
        ? await adminCreateAdAction({ ...input, restaurantId, paid, priceCents: price.trim() === "" ? null : Math.round(Number(price) * 100) })
        : await requestAdAction(input);
      if (!r.ok) return setError({ text: t(r.error), field: "field" in r ? r.field : undefined });
      toast(t(r.message ?? "Done"), "success");
      setReelId("");
      setPrice("");
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3">
        {AD_PLACEMENTS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPlacement(p)}
            className={cn("rounded-2xl border-2 p-3 text-start transition", placement === p ? "border-brand-500 bg-brand-50" : "border-black/10 bg-white")}
            data-testid={`ad-placement-${p}`}
          >
            <span className="block text-base font-extrabold">{t(PLACEMENT_INFO[p].name)}</span>
            <span className="mt-0.5 block text-lg font-black text-brand-600">{t("{price} / day", { price: formatMoney(prices.perDayCents[p]) })}</span>
            <span className="mt-1 block text-xs leading-snug text-ink-muted">{t(PLACEMENT_INFO[p].about)}</span>
          </button>
        ))}
      </div>

      {admin && (
        <label className="block">
          <span className="label">{t("Restaurant")}</span>
          <select className="input" value={restaurantId} onChange={(e) => (setRestaurantId(e.target.value), setReelId(""))} data-testid="ad-restaurant">
            <option value="">{t("Pick a restaurant")}</option>
            {restaurants!.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {needsReel && (
        <div>
          <span className="label">{t("The reel to show")}</span>
          {myReels.length === 0 ? (
            <p className="text-sm text-ink-muted">{admin && !restaurantId ? t("Pick a restaurant first.") : t("No published reels yet. Upload a reel first.")}</p>
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {myReels.map((r) => (
                <button key={r.id} type="button" onClick={() => setReelId(r.id)} className={cn("w-24 shrink-0 overflow-hidden rounded-xl border-2 text-start", reelId === r.id ? "border-brand-500" : "border-transparent")} data-testid="ad-reel">
                  {r.posterUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={r.posterUrl} alt="" className="aspect-[9/16] w-full bg-black/10 object-cover" />
                  ) : (
                    <span className="block aspect-[9/16] w-full bg-black/10" />
                  )}
                  <span className="block truncate px-1 py-0.5 text-xs font-semibold">{r.dish}</span>
                </button>
              ))}
            </div>
          )}
          {error?.field === "reelId" && <p className="mt-1 text-sm font-semibold text-red-600">{error.text}</p>}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="label">{t("Start date")}</span>
          <input type="date" className="input" min={today} value={startDay} onChange={(e) => setStartDay(e.target.value)} data-testid="ad-start" />
        </label>
        <label className="block">
          <span className="label">{t("Number of days")}</span>
          <input type="number" inputMode="numeric" className="input" min={1} max={MAX_AD_DAYS} value={days} onChange={(e) => setDays(Math.max(1, Math.min(MAX_AD_DAYS, Number(e.target.value) || 1)))} data-testid="ad-days" />
        </label>
        <label className="block">
          <span className="label">{t("Who sees it")}</span>
          <select className="input" value={radius} onChange={(e) => setRadius(e.target.value)}>
            <option value="">{t("Everyone in Lebanon")}</option>
            {[3, 5, 10, 20].map((k) => (
              <option key={k} value={k}>
                {t("Customers within {n} km", { n: k })}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error?.field === "startDay" && <p className="text-sm font-semibold text-red-600">{error.text}</p>}

      {placement === "APP_OPEN" && booked.length > 0 && (
        <p className="text-sm text-ink-muted">
          {t("The opening ad is already booked on:")} {booked.map((b) => `${formatDate(b.from)} – ${formatDate(b.to)}`).join(" · ")}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-cream p-4">
        <div>
          <p className="text-sm text-ink-muted">{t("{price} / day × {n} days", { price: formatMoney(q.perDayCents), n: q.days })}</p>
          <p className="text-2xl font-black" data-testid="ad-total">
            {formatMoney(q.totalCents)}
          </p>
          <p className="text-xs text-ink-muted">{admin ? t("Leave the price empty to use this price, or type 0 for a free ad.") : t("Paid in advance by Whish once numnum approves it. The ad runs after the payment.")}</p>
        </div>
        {admin && (
          <div className="flex items-end gap-3">
            <label className="block w-36">
              <span className="label">{t("Price ($)")}</span>
              <input className="input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={(q.totalCents / 100).toString()} />
            </label>
            <label className="flex h-11 items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> {t("Already paid")}
            </label>
          </div>
        )}
        <Button onClick={submit} loading={pending} data-testid="ad-submit">
          {admin ? t("Book this ad") : t("Request this ad")}
        </Button>
      </div>
      {error && !["reelId", "startDay"].includes(error.field ?? "") && <Alert tone="red">{error.text}</Alert>}
    </div>
  );
}

/** Ads with their numbers. Restaurants can cancel a request; numnum approves, pauses and stops. */
export function AdList({ ads, admin = false, showRestaurant = false, whish, empty }: { ads: AdRow[]; admin?: boolean; showRestaurant?: boolean; whish?: { name: string; number: string; restaurant: string }; empty?: string }) {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const now = useMemo(() => Date.now(), []);
  const run = (fn: () => Promise<{ ok: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      toast(t((r.ok ? r.message : r.error) ?? "Done"), r.ok ? "success" : "error");
      router.refresh();
    });

  if (!ads.length && empty) return <p className="rounded-xl bg-cream px-4 py-6 text-center text-sm text-ink-muted">{empty}</p>;
  if (!ads.length) return <EmptyState icon={<Megaphone className="h-6 w-6" />} title={t("No ads yet")} body={t("Book an ad above: it shows here with its views, taps and orders.")} />;
  return (
    <ul className="space-y-3">
      {ads.map((a) => {
        const s = runState(a, now);
        return (
          <li key={a.id} className="rounded-2xl border border-black/[0.07] bg-white p-4 shadow-sm transition hover:shadow-md" data-testid="ad-row">
            <div className="flex items-start gap-3">
              <AdThumb ad={a} />
              <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                {showRestaurant && <p className="text-sm font-bold text-ink-soft">{a.restaurant}</p>}
                <p className="text-base font-extrabold">
                  {t(PLACEMENT_INFO[a.placement].name)}
                  {a.reel && <span className="font-semibold text-ink-muted"> · {a.reel.dish}</span>}
                </p>
                <p className="text-sm text-ink-muted">
                  {formatDate(a.startDate)} – {formatDate(a.endDate)} · {formatMoney(a.priceCents)}
                  {a.radiusKm ? ` · ${t("within {n} km", { n: a.radiusKm })}` : ""}
                </p>
              </div>
              <Badge tone={s.tone}>{t(s.label)}</Badge>
              </div>
              </div>
            </div>
            {a.rejectReason && <p className="mt-2 text-sm text-red-700">{t("Reason: {reason}", { reason: a.rejectReason })}</p>}
            {!admin && a.status === "AWAITING_PAYMENT" && whish && (
              <div className="mt-3 rounded-2xl bg-amber-50 p-4" data-testid="ad-pay">
                {a.paymentSubmittedAt ? (
                  <p className="text-sm font-semibold">{t("Thanks! numnum will confirm your payment and start the ad.")}</p>
                ) : (
                  <>
                    <p className="text-base font-extrabold">{t("Pay {price} by Whish to start this ad", { price: formatMoney(a.priceCents) })}</p>
                    <dl className="mt-2 space-y-1 text-sm">
                      <div className="flex justify-between gap-3">
                        <dt className="text-ink-muted">{t("Send to")}</dt>
                        <dd className="font-bold">{whish.name}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-ink-muted">{t("Whish number")}</dt>
                        <dd className="font-bold" dir="ltr">
                          <button type="button" onClick={() => navigator.clipboard?.writeText(whish.number).then(() => toast(t("Copied"), "success"))} className="underline decoration-dotted" data-testid="ad-whish-number">
                            {whish.number}
                          </button>
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-ink-muted">{t("Transfer note")}</dt>
                        <dd className="font-bold">{t("{restaurant} ad", { restaurant: whish.restaurant })}</dd>
                      </div>
                    </dl>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <input className="input h-10 min-w-0 flex-1" placeholder={t("Whish transfer reference (optional)")} value={refs[a.id] ?? ""} onChange={(e) => setRefs({ ...refs, [a.id]: e.target.value })} />
                      <Button size="sm" loading={pending} onClick={() => run(() => submitAdPaymentAction(a.id, refs[a.id] ?? ""))} data-testid="ad-paid">
                        {t("I've paid")}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}
            {admin && a.status === "AWAITING_PAYMENT" && (
              <p className="mt-2 text-sm">
                {a.paymentSubmittedAt ? `Restaurant says it paid ${formatMoney(a.priceCents)} by Whish${a.paymentRef ? ` (ref ${a.paymentRef})` : ""}. Check Whish, then confirm.` : `Waiting for the restaurant to pay ${formatMoney(a.priceCents)} by Whish.`}
              </p>
            )}
            {(a.status === "APPROVED" || a.status === "PAUSED" || a.status === "CANCELED") && (
              <dl className="mt-3 grid grid-cols-3 divide-x divide-black/5 rounded-xl bg-cream py-2 text-center sm:grid-cols-5">
                {[
                  [t("Reach"), a.reach.toLocaleString()],
                  [t("Views"), a.views.toLocaleString()],
                  [t("Taps"), a.taps.toLocaleString()],
                  [t("Orders"), a.orders.toLocaleString()],
                  [t("Sales"), formatMoney(a.salesCents)],
                ].map(([k, v]) => (
                  <div key={k} className="px-2 py-0.5">
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{k}</dt>
                    <dd className="tabular text-lg font-black">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
            {open === a.id && <AdInsights ad={a} />}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {(a.status === "APPROVED" || a.status === "PAUSED" || a.status === "CANCELED") && a.views > 0 && (
                <Button size="sm" variant={open === a.id ? "secondary" : "primary"} onClick={() => setOpen(open === a.id ? null : a.id)} data-testid="ad-insights-toggle">
                  {open === a.id ? t("Hide insights") : t("See insights")}
                </Button>
              )}
              {admin && a.status === "AWAITING_PAYMENT" && (
                <Button size="sm" loading={pending} onClick={() => window.confirm(`Did ${formatMoney(a.priceCents)} arrive on Whish?`) && run(() => confirmAdPaymentAction(a.id))} data-testid="ad-confirm-payment">
                  Confirm payment
                </Button>
              )}
              {!admin && a.status === "REQUESTED" && (
                <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => cancelAdRequestAction(a.id))}>
                  {t("Cancel request")}
                </Button>
              )}
              {admin && a.status === "REQUESTED" && (
                <>
                  <input className="input h-9 w-28" inputMode="decimal" placeholder={(a.priceCents / 100).toString()} value={prices[a.id] ?? ""} onChange={(e) => setPrices({ ...prices, [a.id]: e.target.value })} aria-label={t("Price ($)")} />
                  <Button size="sm" loading={pending} onClick={() => run(() => approveAdAction(a.id, prices[a.id]?.trim() ? Math.round(Number(prices[a.id]) * 100) : null))} data-testid="ad-approve">
                    {t("Approve")}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={pending}
                    onClick={() => {
                      const reason = window.prompt(t("Why? (the restaurant sees this)")) ?? "";
                      run(() => rejectAdAction(a.id, reason));
                    }}
                  >
                    {t("Reject")}
                  </Button>
                </>
              )}
              {admin && a.status === "APPROVED" && Date.parse(a.endDate) > now && (
                <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => adStateAction(a.id, "PAUSE"))}>
                  {t("Pause")}
                </Button>
              )}
              {admin && a.status === "PAUSED" && (
                <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => adStateAction(a.id, "RESUME"))}>
                  {t("Resume")}
                </Button>
              )}
              {admin && (a.status === "APPROVED" || a.status === "PAUSED" || a.status === "AWAITING_PAYMENT") && Date.parse(a.endDate) > now && (
                <Button size="sm" variant="secondary" loading={pending} onClick={() => window.confirm(t("Stop this ad for good?")) && run(() => adStateAction(a.id, "STOP"))}>
                  {t("Stop")}
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function AdThumb({ ad }: { ad: AdRow }) {
  const Icon = PLACEMENT_ICON[ad.placement];
  return ad.reel?.posterUrl ? (
    <div className="relative h-20 w-14 shrink-0 overflow-hidden rounded-xl bg-black">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={ad.reel.posterUrl} alt="" className="h-full w-full object-cover" />
      <span className="absolute bottom-1 left-1 grid h-5 w-5 place-items-center rounded-md bg-white/90 text-ink">
        <Icon className="h-3 w-3" />
      </span>
    </div>
  ) : (
    <div className="grid h-20 w-14 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
      <Icon className="h-6 w-6" />
    </div>
  );
}

const TABS = [
  { key: "live", label: "Running" },
  { key: "next", label: "Scheduled" },
  { key: "pay", label: "Waiting for payment" },
  { key: "done", label: "Ended" },
  { key: "all", label: "All" },
] as const;

/** Admin: every ad, in tabs by state. */
export function AdBoard({ ads }: { ads: AdRow[] }) {
  const now = useMemo(() => Date.now(), []);
  const groups = useMemo(() => {
    const live = (a: AdRow) => (a.status === "APPROVED" || a.status === "PAUSED") && Date.parse(a.startDate) <= now && Date.parse(a.endDate) >= now;
    return {
      live: ads.filter(live),
      next: ads.filter((a) => a.status === "APPROVED" && Date.parse(a.startDate) > now),
      pay: ads.filter((a) => a.status === "AWAITING_PAYMENT"),
      done: ads.filter((a) => !live(a) && !["REQUESTED", "AWAITING_PAYMENT"].includes(a.status) && !(a.status === "APPROVED" && Date.parse(a.startDate) > now)),
      all: ads,
    };
  }, [ads, now]);
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>(groups.live.length ? "live" : "all");
  return (
    <div>
      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-cream p-1">
        {TABS.map((x) => (
          <button
            key={x.key}
            type="button"
            onClick={() => setTab(x.key)}
            className={cn("shrink-0 rounded-lg px-3 py-1.5 text-sm font-semibold transition", tab === x.key ? "bg-white text-ink shadow-sm" : "text-ink-muted hover:text-ink")}
          >
            {x.label} <span className="tabular ml-1 text-xs text-ink-muted">{groups[x.key].length}</span>
          </button>
        ))}
      </div>
      <AdList ads={groups[tab]} admin showRestaurant empty="Nothing here." />
    </div>
  );
}

/** Admin: the per-day prices restaurants see. */
export function AdPricesForm({ prices }: { prices: AdPrices }) {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const initial = { APP_OPEN: String(prices.perDayCents.APP_OPEN / 100), FEED: String(prices.perDayCents.FEED / 100), RESTAURANTS_TOP: String(prices.perDayCents.RESTAURANTS_TOP / 100) };
  const [v, setV] = useState<Record<AdPlacementName, string>>(initial);
  const changed = AD_PLACEMENTS.some((p) => v[p] !== initial[p]);
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-3">
        {AD_PLACEMENTS.map((p) => {
          const Icon = PLACEMENT_ICON[p];
          return (
            <label key={p} className="flex flex-col rounded-2xl border border-black/[0.07] bg-cream/60 p-4 transition focus-within:border-brand-500 focus-within:bg-white">
              <span className="flex items-center gap-2">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-500 text-white">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="font-extrabold">{t(PLACEMENT_INFO[p].name)}</span>
              </span>
              <span className="mt-2 text-xs leading-relaxed text-ink-muted">{t(PLACEMENT_INFO[p].about)}</span>
              <span className="mt-auto flex items-baseline gap-1 pt-3">
                <span className="text-2xl font-black text-ink-muted">$</span>
                <input
                  className="w-full min-w-0 bg-transparent text-3xl font-black tabular outline-none"
                  inputMode="decimal"
                  value={v[p]}
                  onChange={(e) => setV({ ...v, [p]: e.target.value })}
                  data-testid={`ad-price-${p}`}
                />
                <span className="shrink-0 text-sm font-semibold text-ink-muted">{t("/ day")}</span>
              </span>
            </label>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-end gap-3">
        {changed && <span className="text-sm text-ink-muted">{t("Unsaved changes")}</span>}
        <Button
          loading={pending}
          disabled={!changed}
          onClick={() =>
            start(async () => {
              const per = Object.fromEntries(AD_PLACEMENTS.map((p) => [p, Math.round(Number(v[p]) * 100)]));
              const r = await saveAdPricesAction(per);
              toast(t(r.ok ? r.message ?? "Saved" : r.error), r.ok ? "success" : "error");
              router.refresh();
            })
          }
        >
          {t("Save prices")}
        </Button>
      </div>
    </div>
  );
}
