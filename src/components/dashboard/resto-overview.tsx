import Link from "@/components/link";
import { AlertTriangle, Award, Download, Plus, ArrowDownRight, ArrowRight, ArrowUpRight, Camera, Clock, Film, Lightbulb, Power, Sparkles, Star, TrendingDown, UserMinus, Users } from "lucide-react";
import { prisma } from "@/server/db";
import { restoDayMoney, restoExtras, restoLive, restoOverview, offlineInBusyHours, offlineLog, busySlots, type RMoney } from "@/server/resto-overview";
import { GoalCard } from "@/components/dashboard/goal-card";
import { DailyBars, DayPicker } from "@/components/admin/ceo";
import { RestoLivePanel } from "@/components/dashboard/resto-live";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { getT } from "@/i18n/server";

type T = Awaited<ReturnType<typeof getT>>;
const ORANGE = "#e76624";
const pct = (a: number, b: number) => (b ? (a - b) / b : a ? 1 : 0);
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Delta({ t, now, before, label }: { t: T; now: number; before: number; label: string }) {
  if (!now && !before) return <span className="text-xs text-[var(--c-muted)]">{t("no change")} {label}</span>;
  const p = pct(now, before);
  const up = p >= 0;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-bold", up ? "text-[var(--c-up)]" : "text-[var(--c-down)]")}>
      {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
      {before ? `${Math.abs(Math.round(p * 100))}%` : t("new")} <span className="font-medium text-[var(--c-muted)]">{label}</span>
    </span>
  );
}

function Card({ title, sub, children, className, testid }: { title: string; sub?: string; children: React.ReactNode; className?: string; testid?: string }) {
  return (
    <section className={cn("rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5", className)} data-testid={testid}>
      <h2 className="text-base font-extrabold">{title}</h2>
      {sub && <p className="mb-3 text-xs text-[var(--c-muted)]">{sub}</p>}
      {!sub && <div className="mb-3" />}
      {children}
    </section>
  );
}

function Head({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 mt-8 flex items-center gap-2 text-sm font-extrabold uppercase tracking-wider before:h-4 before:w-1.5 before:rounded-full before:bg-[#e76624]">{children}</h2>;
}

function MoneyTile({ t, label, m, cur, cmp, cmpLabel, hero, testid }: { t: T; label: string; m: RMoney; cur: string; cmp?: RMoney; cmpLabel?: string; hero?: boolean; testid?: string }) {
  return (
    <div className={cn("rounded-2xl border p-5", hero ? "border-[#e76624]/50 bg-gradient-to-br from-[#e76624]/25 to-[var(--c-card)]" : "border-[var(--c-line)] bg-[var(--c-card)]")} data-testid={testid}>
      <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{label}</div>
      <div className={cn("mt-1 font-black tabular-nums tracking-tight", hero ? "text-4xl" : "text-3xl")}>{formatMoney(m.salesCents, cur)}</div>
      <div className="text-xs text-[var(--c-muted)]">{t("cash sales (completed orders)")}</div>
      <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--c-text2)]">
        <span>{t("{c} completed of {n} orders", { c: m.completed, n: m.orders })}</span>
        {m.completed > 0 && <span>{t("avg {v}", { v: formatMoney(m.avgCents, cur) })}</span>}
        {m.newCustomers > 0 && <span>{t("{n} new customers", { n: m.newCustomers })}</span>}
      </div>
      {cmp && cmpLabel && (
        <div className="mt-2">
          <Delta t={t} now={m.salesCents} before={cmp.salesCents} label={cmpLabel} />
        </div>
      )}
    </div>
  );
}

type Tip = { Icon: typeof Lightbulb; text: string; href: string; cta: string; urgent?: boolean };

/** The restaurant's own overview, below the header. Everything loads in one round of parallel queries. */
export async function RestoOverviewBody({ t, locale, rid, slug, cur, range, day, owner, manager, online, orderingReady }: { t: T; locale: string; rid: string; slug: string; cur: string; range: number; day?: string; owner: boolean; manager: boolean; online: boolean; orderingReady: boolean }) {
  const [o, live, picked, noPhoto, reelCount, topReels, offLog, x] = await Promise.all([
    restoOverview(rid, range),
    restoLive(rid, slug),
    day ? restoDayMoney(rid, day) : Promise.resolve(null),
    prisma.menuItem.count({ where: { restaurantId: rid, archived: false, images: { none: {} } } }),
    prisma.reel.count({ where: { restaurantId: rid, status: "READY", visibility: "PUBLISHED" } }),
    prisma.reel.findMany({ where: { restaurantId: rid, status: "READY", visibility: "PUBLISHED" }, orderBy: [{ orderInits: "desc" }, { viewCount: "desc" }], take: 5, select: { id: true, posterUrl: true, viewCount: true, orderInits: true, creatorId: true, menuItem: { select: { name: true } } } }),
    offlineLog(rid),
    restoExtras(rid, range),
  ]);
  const offline = offlineInBusyHours(offLog, o.heat);
  const oc = o.outcome;
  const lastN = t("last {n} days", { n: range });
  const vsPrev = t("vs the {n} days before", { n: range });
  const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale === "ar" ? "ar-LB" : "en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

  // ── Tips, from their own data, most urgent first
  const tips: Tip[] = [];
  if (!online && orderingReady) tips.push({ Icon: Power, text: t("You're Offline: customers can see your menu but can't order."), href: "/dashboard", cta: t("Go online at the top"), urgent: true });
  if (noPhoto) tips.push({ Icon: Camera, text: t("{n} dishes have no photo, so customers can't see them.", { n: noPhoto }), href: "/dashboard/menu/photos", cta: t("Add photos"), urgent: true });
  if (!reelCount) tips.push({ Icon: Film, text: t("You have no reel yet. Restaurants with reels get far more orders."), href: "/dashboard/reels/new", cta: t("Upload a reel"), urgent: true });
  for (const off of offline.slice(0, 2))
    tips.push({ Icon: Power, text: t("You were Offline {day} at {hour}, one of your busiest hours (usually {n} orders).", { day: t(DAYS[off.dow - 1]), hour: hourLabel(off.hour), n: off.usual }), href: "/dashboard", cta: t("Stay online at busy hours") });
  if (oc.missedOrders) tips.push({ Icon: TrendingDown, text: t("You missed {n} orders worth {v} ({period}): rejected or not delivered.", { n: oc.missedOrders, v: formatMoney(oc.missedCents, cur), period: lastN }), href: "/dashboard/orders?status=REJECTED", cta: t("See why") });
  if (oc.acceptMin != null && oc.acceptMin > 3) tips.push({ Icon: Clock, text: t("Customers usually wait {n} min before you accept. Under 2 minutes keeps them happy.", { n: Math.round(oc.acceptMin) }), href: "/dashboard/orders", cta: t("Turn on the order sound") });
  if (o.lookNoOrder[0]) tips.push({ Icon: Sparkles, text: t("\"{dish}\" was opened {n} times but rarely ordered: check its photo, price or add a deal.", { dish: o.lookNoOrder[0].name, n: o.lookNoOrder[0].views }), href: `/dashboard/menu/${o.lookNoOrder[0].id}`, cta: t("Edit dish") });
  if (o.lapsed.length) tips.push({ Icon: UserMinus, text: t("{n} regular customers haven't ordered in 30 days.", { n: o.lapsed.length }), href: "#lapsed", cta: t("See who") });
  if (reelCount && o.topDishes.length && !tips.length) tips.push({ Icon: Star, text: t("Great work! Post a new reel of your best seller to keep orders coming."), href: "/dashboard/reels/new", cta: t("Upload a reel") });

  const [yy, mm] = o.today.split("-").map(Number);
  const daysLeft = new Date(Date.UTC(yy, mm, 0)).getUTCDate() - Number(o.today.slice(8));

  // ── Charts
  const salesPts = o.series.map((d) => ({ day: d.day, value: d.sales, lines: [formatMoney(d.sales, cur), t("{n} orders", { n: d.orders })] }));
  const orderPts = o.series.map((d) => ({ day: d.day, value: d.orders, lines: [t("{n} orders", { n: d.orders }), t("{n} completed", { n: d.completed })] }));

  // ── Busy hours (last 90 days)
  const hm = new Map(o.heat.map((h) => [`${h.dow}-${h.hour}`, h.n]));
  const hmax = Math.max(1, ...o.heat.map((h) => h.n));
  const busy = busySlots(o.heat, 3);
  const hours = Array.from({ length: 24 }, (_, h) => h);

  // ── Money numnum brought
  // Commission is charged in US dollars on the food (before delivery); "kept" only makes sense in one currency.
  const kept = cur === "USD" ? o.period.salesCents - o.brought.commissionCents : null;
  const perDollar = o.brought.commissionCents ? o.brought.baseCents / o.brought.commissionCents : null;

  const ended = [
    { k: t("Completed"), v: oc.completed, c: "#0aac23" },
    { k: t("In progress"), v: oc.inProgress, c: "#338ced" },
    { k: t("Rejected"), v: oc.rejected, c: "#d28e05" },
    { k: t("Canceled or not delivered"), v: oc.canceled + oc.failed, c: "#eb6263" },
  ];
  const finished = oc.completed + oc.rejected + oc.canceled + oc.failed;

  return (
    <div className="ceo" data-testid="resto-overview">
      {/* One toolbar: the period on the start side; the day and the download on the end side.
          Phones: the period across the top, the day and the download side by side under it. */}
      <div className="mb-3 flex flex-col gap-2 rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-2 sm:flex-row sm:items-center sm:justify-between" data-testid="resto-toolbar">
        <div className="grid grid-cols-3 rounded-xl bg-[var(--c-soft)] p-1 text-sm font-semibold sm:inline-grid">
          {[7, 30, 90].map((d) => (
            <Link key={d} href={d === 30 ? "/dashboard" : `/dashboard?days=${d}`} scroll={false} className={cn("rounded-lg px-4 py-1.5 text-center", d === range ? "bg-[var(--c-card)] text-[var(--c-text)] shadow-sm" : "text-[var(--c-muted)]")} aria-current={d === range ? "true" : undefined} data-testid={`resto-range-${d}`}>
              {t("{n} days", { n: d })}
            </Link>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <DayPicker day={day ?? o.today} today={o.today} className="min-w-0 flex-1 sm:flex-none" />
          {manager && (
            <a href={`/api/dashboard/export?days=${range}`} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-[var(--c-line)] bg-[var(--c-soft)] px-3 text-sm font-semibold text-[var(--c-text)]" title={t("Download orders (spreadsheet)")} aria-label={t("Download orders (spreadsheet)")} data-testid="resto-export">
              <Download className="h-4 w-4" />
              <span>{t("Download")}</span>
            </a>
          )}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MoneyTile t={t} label={t("Today")} m={o.todayM} cur={cur} cmp={o.yesterdayM} cmpLabel={t("vs yesterday")} hero testid="resto-today" />
        <MoneyTile t={t} label={t("Yesterday")} m={o.yesterdayM} cur={cur} />
        {picked && day ? <MoneyTile t={t} label={fmtDay(day)} m={picked} cur={cur} testid="resto-picked" /> : <MoneyTile t={t} label={t("Last {n} days", { n: range })} m={o.period} cur={cur} cmp={o.prevPeriod} cmpLabel={vsPrev} />}
        <MoneyTile t={t} label={t("This month so far")} m={o.mtd} cur={cur} cmp={o.lastMtd} cmpLabel={t("vs same point last month")} />
      </div>
      <p className="mt-2 text-xs text-[var(--c-muted)]">{t("Tip: pick any day above, or tap a bar in the charts, to see that day.")}</p>

      {owner && (
        <div className="mt-3 grid gap-3 rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5 md:grid-cols-4" data-testid="resto-brought">
          <div className="md:col-span-1">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{t("numnum brought you")}</div>
            <div className="mt-1 text-3xl font-black tabular-nums">{formatMoney(o.period.salesCents, cur)}</div>
            <div className="text-xs text-[var(--c-muted)]">{t("in completed orders, {period}", { period: lastN })}</div>
          </div>
          <div className="rounded-xl bg-[var(--c-soft)] p-3">
            <div className="text-xs text-[var(--c-muted)]">{t("numnum commission")}</div>
            <div className="text-xl font-extrabold tabular-nums">{formatMoney(o.brought.commissionCents, "USD")}</div>
          </div>
          <div className="rounded-xl bg-[var(--c-soft)] p-3">
            <div className="text-xs text-[var(--c-muted)]">{t("You kept")}</div>
            <div className="text-xl font-extrabold tabular-nums text-[var(--c-up)]">{kept != null ? formatMoney(kept, cur) : "–"}</div>
            <div className="text-[11px] text-[var(--c-muted)]">{t("after numnum commission")}</div>
          </div>
          <div className="rounded-xl bg-[var(--c-soft)] p-3">
            <div className="text-xs text-[var(--c-muted)]">{t("New customers")}</div>
            <div className="text-xl font-extrabold tabular-nums">{o.period.newCustomers}</div>
            <div className="text-[11px] text-[var(--c-muted)]">{t("first completed order with you")}</div>
            {perDollar != null && <div className="text-[11px] text-[var(--c-muted)]">{t("${v} of food sold for every $1 of commission", { v: perDollar.toFixed(1) })}</div>}
          </div>
        </div>
      )}

      <Head>{t("Your progress")}</Head>
      <div className="grid gap-3 lg:grid-cols-3">
        <GoalCard goal={x.goal} currency={cur} canEdit={manager} daysLeft={daysLeft} />
        <Card title={t("Badges")} sub={t("Earned from your last 7 days and reviews")} testid="resto-badges">
          {x.badges.length ? (
            <ul className="space-y-2">
              {x.badges.map((b) => (
                <li key={b.key} className="flex items-center gap-3 rounded-xl bg-[var(--c-soft)] p-2.5">
                  <Award className="h-6 w-6 shrink-0 text-[var(--c-accent)]" />
                  <span>
                    <span className="block text-sm font-bold">{t(b.title)}</span>
                    <span className="block text-xs text-[var(--c-muted)]">{t(b.sub)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("Accept every order in under 3 minutes and don't reject any this week to earn your first badges.")}</p>
          )}
        </Card>
        <Card title={t("Menu score")} sub={t("{n} dishes on your menu", { n: x.menu.total })} testid="resto-menu-score">
          <div className="flex items-center gap-4">
            <div className="relative h-20 w-20 shrink-0">
              <svg viewBox="0 0 36 36" className="h-20 w-20 -rotate-90">
                <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="4" style={{ stroke: "var(--c-soft2)" }} />
                <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="4" strokeLinecap="round" stroke={ORANGE} strokeDasharray={`${(x.menu.score / 100) * 97.4} 97.4`} />
              </svg>
              <span className="absolute inset-0 grid place-items-center text-lg font-black tabular-nums">{x.menu.score}%</span>
            </div>
            <ul className="flex-1 space-y-1 text-xs">
              {[
                { k: "with a photo", v: x.menu.photos, href: "/dashboard/menu/photos" },
                { k: "with a description", v: x.menu.descriptions, href: "/dashboard/menu" },
                { k: "with a reel", v: x.menu.reels, href: "/dashboard/reels/new" },
                { k: "with options or extras", v: x.menu.options, href: "/dashboard/customizations" },
              ].map((r) => (
                <li key={r.k}>
                  <Link href={r.href} className="flex justify-between gap-2">
                    <span className="text-[var(--c-text2)]">{t(r.k)}</span>
                    <b className={cn("tabular-nums", r.v < x.menu.total && "text-[var(--c-accent)]")}>
                      {r.v}/{x.menu.total}
                    </b>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          {x.menu.score < 100 && x.menu.total > 0 && <p className="mt-3 text-xs text-[var(--c-muted)]">{t("Photos count most, then descriptions and reels. Tap a line to fix it.")}</p>}
        </Card>
      </div>

      <Head>{t("Right now")}</Head>
      <RestoLivePanel initial={live} />

      {tips.length > 0 && (
        <>
          <Head>{t("To get more orders")}</Head>
          <ul className="grid gap-2 md:grid-cols-2" data-testid="resto-tips">
            {tips.slice(0, 6).map((tip, i) => (
              <li key={i} className={cn("flex items-start gap-3 rounded-2xl border p-4", tip.urgent ? "border-[#e76624]/50 bg-[#e76624]/10" : "border-[var(--c-line)] bg-[var(--c-card)]")}>
                <tip.Icon className={cn("mt-0.5 h-5 w-5 shrink-0", tip.urgent ? "text-[var(--c-accent)]" : "text-[var(--c-muted)]")} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{tip.text}</p>
                  <Link href={tip.href} className="mt-1 inline-flex items-center gap-1 text-sm font-bold text-[var(--c-accent)]">
                    {tip.cta}
                    <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <Head>{t("Last {n} days", { n: range })}</Head>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card title={t("Sales per day")} sub={t("{v} in {n} days", { v: formatMoney(o.period.salesCents, cur), n: range })} className="lg:col-span-2">
          <DailyBars points={salesPts} kind="money" currency={cur} selected={day} />
        </Card>
        <Card title={t("How orders ended")} sub={lastN} testid="resto-outcome">
          <div className="text-3xl font-black tabular-nums">{finished ? `${Math.round((oc.completed / finished) * 100)}%` : "–"}</div>
          <div className="mb-3 text-xs text-[var(--c-muted)]">{t("of finished orders were completed")}</div>
          <ul className="space-y-1.5 text-sm">
            {ended.map((e) => (
              <li key={e.k} className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: e.c }} />
                <span className="flex-1">{e.k}</span>
                <b className="tabular-nums">{e.v}</b>
              </li>
            ))}
          </ul>
          <div className="mt-4 grid grid-cols-2 gap-2 text-center">
            <div className="rounded-xl bg-[var(--c-soft)] p-2">
              <div className="text-lg font-extrabold tabular-nums">{oc.acceptMin != null ? t("{n} min", { n: oc.acceptMin < 1 ? "<1" : Math.round(oc.acceptMin) }) : "–"}</div>
              <div className="text-[11px] text-[var(--c-muted)]">{t("typical time to accept")}</div>
            </div>
            <div className="rounded-xl bg-[var(--c-soft)] p-2">
              <div className="text-lg font-extrabold tabular-nums">{oc.tookMin != null ? t("{n} min", { n: Math.round(oc.tookMin) }) : "–"}</div>
              <div className="text-[11px] text-[var(--c-muted)]">{oc.promisedMin != null ? t("typical from accept to done (you promise {n} min)", { n: Math.round(oc.promisedMin) }) : t("typical from accept to done")}</div>
            </div>
          </div>
          {oc.missedOrders > 0 && (
            <div className="mt-3 flex items-center gap-2 rounded-xl bg-[var(--c-soft)] p-2.5 text-xs">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--c-down)]" />
              <span>{t("Missed: {n} orders, {v} in lost sales", { n: oc.missedOrders, v: formatMoney(oc.missedCents, cur) })}</span>
            </div>
          )}
        </Card>
        <Card title={t("Orders per day")} sub={t("{n} orders in {d} days", { n: o.period.orders, d: range })} className="lg:col-span-2">
          <DailyBars points={orderPts} kind="count" selected={day} height={180} />
        </Card>
        <Card title={t("Busiest hours")} sub={t("Orders by day and hour, last 90 days")} testid="resto-busy">
          {o.heat.length ? (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-separate border-spacing-[2px] text-[10px]">
                  <tbody>
                    {DAYS.map((d, di) => (
                      <tr key={d}>
                        <th className="pe-1 text-start font-semibold text-[var(--c-muted)]">{t(d)}</th>
                        {hours.map((h) => {
                          const n = hm.get(`${di + 1}-${h}`) ?? 0;
                          return <td key={h} title={`${t(d)} ${hourLabel(h)}: ${t("{n} orders", { n })}`} className="h-3.5 min-w-[7px] rounded-[2px]" style={{ background: n ? ORANGE : "var(--c-soft2)", opacity: n ? 0.25 + 0.75 * (n / hmax) : 1 }} />;
                        })}
                      </tr>
                    ))}
                    <tr>
                      <th />
                      {hours.map((h) => (
                        <td key={h} className="text-center text-[9px] text-[var(--c-muted)]">{h % 6 === 0 ? h : ""}</td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
              {busy.length > 0 && (
                <p className="mt-3 text-xs text-[var(--c-text2)]">
                  <b>{t("Have staff ready:")}</b> {busy.map((b) => `${t(DAYS[b.dow - 1])} ${hourLabel(b.hour)}`).join(" · ")}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("Your busy hours appear after your first orders.")}</p>
          )}
        </Card>
      </div>

      <Head>{t("Your dishes and reels")}</Head>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card title={t("Best sellers")} sub={t("By quantity in completed orders, {period}", { period: lastN })} testid="resto-top-dishes">
          {o.topDishes.length ? (
            <ol className="space-y-2.5">
              {o.topDishes.map((d, i) => (
                <li key={d.id} className="flex items-center gap-3 text-sm">
                  <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-black", i === 0 ? "bg-[#d93d0b] text-white" : "bg-[var(--c-soft2)] text-[var(--c-text2)]")}>{i + 1}</span>
                  {d.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={d.image} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="h-9 w-9 shrink-0 rounded-lg bg-[var(--c-soft2)]" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{d.name}</span>
                    {d.views > 0 && <span className="block text-xs text-[var(--c-muted)]">{t("{n} views", { n: d.views })}</span>}
                  </span>
                  <span className="shrink-0 text-end">
                    <span className="block font-bold tabular-nums">{t("{n} sold", { n: d.qty })}</span>
                    <span className="block text-xs text-[var(--c-muted)] tabular-nums">{formatMoney(d.sales, cur)}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("No completed orders yet.")}</p>
          )}
        </Card>
        <Card title={t("Looked at, rarely ordered")} sub={t("Many views, few orders: check the photo, price or description")} testid="resto-look-no-order">
          {o.lookNoOrder.length ? (
            <ul className="space-y-2.5">
              {o.lookNoOrder.map((d) => (
                <li key={d.id}>
                  <Link href={`/dashboard/menu/${d.id}`} className="flex items-center gap-3 text-sm">
                    {d.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={d.image} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <span className="h-9 w-9 shrink-0 rounded-lg bg-[var(--c-soft2)]" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-semibold">{d.name}</span>
                    <span className="shrink-0 text-xs text-[var(--c-muted)] tabular-nums">{t("{v} views · {n} sold", { v: d.views, n: d.qty })}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("Nothing here: dishes people open are getting ordered.")}</p>
          )}
          {o.neverSold > 0 && <p className="mt-3 text-xs text-[var(--c-muted)]">{t("{n} dishes sold nothing {period}.", { n: o.neverSold, period: lastN })}</p>}
        </Card>
        <Card title={t("Top reels")} sub={t("By orders started from the reel, then views")} testid="resto-top-reels">
          {topReels.length ? (
            <ul className="space-y-2.5">
              {topReels.map((r) => (
                <li key={r.id}>
                  <Link href={`/dashboard/reels/${r.id}`} className="flex items-center gap-3 text-sm">
                    <span className="h-12 w-8 shrink-0 overflow-hidden rounded bg-black">
                      {r.posterUrl && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={r.posterUrl} alt="" className="h-full w-full object-cover" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{r.menuItem.name}</span>
                      {r.creatorId && <span className="block text-xs text-[var(--c-muted)]">{t("by a food creator")}</span>}
                    </span>
                    <span className="shrink-0 text-end text-xs tabular-nums">
                      <span className="block font-bold">{t("{n} orders", { n: r.orderInits })}</span>
                      <span className="block text-[var(--c-muted)]">{t("{n} views", { n: r.viewCount })}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">
              {t("No published reels yet.")}{" "}
              <Link href="/dashboard/reels/new" className="font-semibold text-[var(--c-accent)]">
                {t("Upload one")}
              </Link>
            </p>
          )}
        </Card>
      </div>

      <Head>{t("Ideas from your orders")}</Head>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card title={t("What customers add")} sub={t("Most chosen options and extras, {period}", { period: lastN })} testid="resto-extras">
          {x.extras.length ? (
            <ul className="space-y-2">
              {x.extras.map((e) => (
                <li key={e.name} className="text-sm">
                  <div className="flex justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--c-muted)]" />
                      {e.name}
                    </span>
                    <b className="tabular-nums">{e.n}</b>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-[var(--c-soft2)]">
                    <div className="h-1.5 rounded-full" style={{ width: `${(e.n / Math.max(1, x.extras[0].n)) * 100}%`, background: ORANGE }} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("No options chosen yet. Add extras (cheese, sauces, sizes) to your dishes to raise the order value.")}</p>
          )}
        </Card>
        <Card title={t("Ordered together")} sub={t("Make these a combo or a deal")} testid="resto-pairs">
          {x.pairs.length ? (
            <ul className="space-y-2.5">
              {x.pairs.map((p) => (
                <li key={p.a + p.b} className="flex items-center justify-between gap-2 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{p.a}</span>
                    <span className="block truncate text-[var(--c-text2)]">+ {p.b}</span>
                  </span>
                  <span className="shrink-0 text-xs text-[var(--c-muted)] tabular-nums">{t("{n} orders", { n: p.n })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("Dishes ordered together appear here after a few orders.")}</p>
          )}
          {x.pairs.length > 0 && (
            <Link href="/dashboard/deals" className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-[var(--c-accent)]">
              {t("Create a deal")}
              <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
            </Link>
          )}
        </Card>
        <Card title={t("How you compare")} sub={t("You vs a typical numnum restaurant (middle value), last 30 days")} testid="resto-compare">
          <ul className="space-y-3 text-sm">
            {[
              { k: "Time to accept", me: x.compare.mine.acceptMin, all: x.compare.everyone.acceptMin, f: (v: number) => t("{n} min", { n: v < 1 ? "<1" : Math.round(v) }), better: "low" },
              { k: "Typical order", me: x.compare.mine.avgCents, all: x.compare.everyone.avgCents, f: (v: number) => formatMoney(Math.round(v), "USD"), better: "high" },
              { k: "Orders rejected", me: x.compare.mine.rejectRate, all: x.compare.everyone.rejectRate, f: (v: number) => `${Math.round(v * 100)}%`, better: "low" },
            ].map((r) => {
              const enough = x.compare.everyone.restaurants >= 3;
              const same = r.me != null && r.all != null && Math.abs(r.me - r.all) <= Math.abs(r.all) * 0.05;
              const good = r.me != null && r.all != null && (r.better === "low" ? r.me <= r.all : r.me >= r.all);
              const judged = enough && r.me != null && r.all != null && !same;
              return (
                <li key={r.k}>
                  <div className="text-xs font-semibold text-[var(--c-muted)]">{t(r.k)}</div>
                  <div className="mt-0.5 flex items-baseline justify-between gap-2">
                    <span className={cn("text-lg font-extrabold tabular-nums", judged && (good ? "text-[var(--c-up)]" : "text-[var(--c-down)]"))}>{r.me != null ? r.f(r.me) : "–"}</span>
                    <span className="text-xs text-[var(--c-muted)]">{t("typical: {v}", { v: r.all != null ? r.f(r.all) : "–" })}</span>
                  </div>
                  {enough && r.me != null && r.all != null && <div className="text-[11px] font-semibold text-[var(--c-text2)]">{t(same ? "About the same as others" : good ? "Better than most" : "Behind most")}</div>}
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-[11px] text-[var(--c-muted)]">
            {x.compare.everyone.restaurants >= 3 ? t("Based on {n} restaurants. Other restaurants are never named.", { n: x.compare.everyone.restaurants }) : t("The comparison gets meaningful as more restaurants receive orders on numnum.")}
          </p>
        </Card>
      </div>

      <Head>{t("Your customers")}</Head>
      <div className="grid gap-3 lg:grid-cols-2">
        <Card title={t("Your regulars")} sub={t("Your best customers: thank them or reward them")} testid="resto-regulars">
          {o.regulars.length ? (
            <ul className="divide-y divide-[var(--c-line)]">
              {o.regulars.map((c, i) => (
                <li key={i} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <Users className="h-4 w-4 shrink-0 text-[var(--c-muted)]" />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{c.name}</span>
                      <span className="block text-xs text-[var(--c-muted)]" dir="ltr">{c.phone}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-end text-xs tabular-nums">
                    <span className="block font-bold">{t("{n} orders · {v}", { n: c.orders, v: formatMoney(c.spent, cur) })}</span>
                    <span className="block text-[var(--c-muted)]">{t("last: {d}", { d: new Date(c.last).toLocaleDateString(locale === "ar" ? "ar-LB" : "en-GB", { day: "numeric", month: "short", timeZone: "Asia/Beirut" }) })}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--c-muted)]">{t("Your regulars appear here after a few completed orders.")}</p>
          )}
        </Card>
        <section id="lapsed">
          <Card title={t("Stopped ordering")} sub={t("Ordered 3+ times, but not in the last 30 days")} testid="resto-lapsed" className="h-full">
            {o.lapsed.length ? (
              <ul className="divide-y divide-[var(--c-line)]">
                {o.lapsed.slice(0, 8).map((c, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{c.name}</span>
                      <span className="block text-xs text-[var(--c-muted)]" dir="ltr">{c.phone}</span>
                    </span>
                    <span className="shrink-0 text-end text-xs tabular-nums">
                      <span className="block font-bold">{t("{n} orders", { n: c.orders })}</span>
                      <span className="block text-[var(--c-muted)]">{t("{n} days ago", { n: Math.floor((Date.now() - new Date(c.last).getTime()) / 86_400_000) })}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--c-muted)]">{t("Nobody: your regulars keep coming back.")}</p>
            )}
            {o.lapsed.length > 0 && <p className="mt-3 text-xs text-[var(--c-muted)]">{t("Bring them back with a deal on NumOffers.")}</p>}
          </Card>
        </section>
      </div>

      {owner && (
        <>
          <Head>{t("Billing")}</Head>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
              <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{t("Commission this month")}</div>
              <div className="mt-1 text-2xl font-black tabular-nums">{formatMoney(o.commissionMonthCents, "USD")}</div>
              <div className="text-xs text-[var(--c-muted)]">{t("Only completed orders are charged.")}</div>
            </div>
            <Link href="/dashboard/billing" className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5">
              <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{t("Next invoice")}</div>
              {o.nextInvoice ? (
                <>
                  <div className="mt-1 text-2xl font-black tabular-nums">{formatMoney(o.nextInvoice.dueCents, "USD")}</div>
                  <div className="text-xs text-[var(--c-muted)]">
                    {o.nextInvoice.number} · {t("due {d}", { d: new Date(o.nextInvoice.dueDate).toLocaleDateString(locale === "ar" ? "ar-LB" : "en-GB", { day: "numeric", month: "short", timeZone: "Asia/Beirut" }) })}
                  </div>
                </>
              ) : (
                <div className="mt-1 text-sm text-[var(--c-text2)]">{t("Nothing to pay right now.")}</div>
              )}
            </Link>
          </div>
        </>
      )}
      <div className="h-6" />
    </div>
  );
}
