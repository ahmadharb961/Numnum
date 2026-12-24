import Link from "@/components/link";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, BadgeCheck, CircleDollarSign, Clapperboard, Eye, Megaphone, ShoppingBag, Store, Users } from "lucide-react";
import { getSettings } from "@/server/settings";
import { suspiciousRestaurants } from "@/server/analytics";
import { appStats } from "@/server/app-devices";
import { attention, ceoOverview, dayMoney, funnel, leaders, quietRestaurants } from "@/server/ceo";
import { visitorsByDay } from "@/server/presence";
import { DailyBars, DayPicker, LivePanel } from "@/components/admin/ceo";
import { formatMoney } from "@/lib/money";
import { addDays, beirutDayStart, beirutToday, isYmd } from "@/lib/ads";
import { cn, compactNumber } from "@/lib/utils";

export const metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

const RANGES = [7, 30, 90] as const;
const money = (c: number) => formatMoney(c);
const pct = (a: number, b: number) => (b ? (a - b) / b : a ? 1 : 0);
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

function Delta({ now, before, label }: { now: number; before: number; label: string }) {
  if (!now && !before) return <span className="text-xs text-[var(--c-muted)]">no change {label}</span>;
  const p = pct(now, before);
  const up = p >= 0;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-bold", up ? "text-[var(--c-up)]" : "text-[var(--c-down)]")}>
      {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
      {before ? `${Math.abs(Math.round(p * 100))}%` : "new"} <span className="font-medium text-[var(--c-muted)]">{label}</span>
    </span>
  );
}

function Card({ title, sub, children, className, action }: { title: string; sub?: string; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <section className={cn("rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-5", className)}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold">{title}</h2>
          {sub && <p className="text-xs text-[var(--c-muted)]">{sub}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

type M = { commissionCents: number; gmvCents: number; orders: number; adCents: number; billable: number };
function MoneyTile({ label, m, cmp, cmpLabel, hero, testid }: { label: string; m: M; cmp?: M; cmpLabel?: string; hero?: boolean; testid?: string }) {
  return (
    <div className={cn("rounded-2xl border p-5", hero ? "border-[#e76624]/50 bg-gradient-to-br from-[#e76624]/25 to-[var(--c-card)]" : "border-[var(--c-line)] bg-[var(--c-card)]")} data-testid={testid}>
      <div className="text-xs font-bold uppercase tracking-wider text-[var(--c-muted)]">{label}</div>
      <div className={cn("mt-1 font-black tabular-nums tracking-tight", hero ? "text-4xl" : "text-3xl")}>{money(m.commissionCents)}</div>
      <div className="text-xs text-[var(--c-muted)]">commission earned</div>
      <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--c-text2)]">
        <span>{m.orders} orders</span>
        <span>{money(m.gmvCents)} food sales</span>
        {m.adCents > 0 && <span>+ {money(m.adCents)} ads</span>}
      </div>
      {cmp && cmpLabel && (
        <div className="mt-2">
          <Delta now={m.commissionCents} before={cmp.commissionCents} label={cmpLabel} />
        </div>
      )}
    </div>
  );
}

function Rank({ i }: { i: number }) {
  return <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-black", i === 0 ? "bg-[#d93d0b] text-white" : "bg-[var(--c-soft2)] text-[var(--c-text2)]")}>{i + 1}</span>;
}

export default async function AdminOverview({ searchParams }: { searchParams: Promise<{ range?: string; day?: string }> }) {
  const sp = await searchParams;
  const range = RANGES.find((r) => String(r) === sp.range) ?? 30;
  // One round of parallel queries, so the page appears at once.
  const today = beirutToday();
  const day = isYmd(sp.day) && sp.day <= today ? sp.day : null;
  const from = beirutDayStart(addDays(today, -(range - 1)));
  const settingsP = getSettings();
  const [o, settings, picked, pickedBefore, visits, steps, top, need, quiet, apps, suspicious] = await Promise.all([
    ceoOverview(range),
    settingsP,
    day ? dayMoney(day) : null,
    day ? dayMoney(addDays(day, -7)) : null,
    visitorsByDay(addDays(today, -(range - 1))),
    funnel(from),
    leaders(from),
    attention(),
    quietRestaurants(from),
    appStats(),
    settingsP.then((st) => suspiciousRestaurants(st.suspiciousRejectRate)),
  ]);
  const vMap = new Map(visits.map((v) => [v.day, v]));
  const q = (patch: Record<string, string | number | null>) => {
    const p = new URLSearchParams();
    const all = { range: range === 30 ? null : range, day, ...patch };
    for (const [k, v] of Object.entries(all)) if (v != null) p.set(k, String(v));
    const s = p.toString();
    return s ? `/admin?${s}` : "/admin";
  };
  const revenue = o.period.commissionCents + o.period.adCents;
  const avgOrder = o.period.billable ? Math.round(o.period.gmvCents / o.period.billable) : 0;
  const avgCommission = o.period.billable ? Math.round(o.period.commissionCents / o.period.billable) : 0;
  const statusRows = [
    { k: "Completed", n: o.status.completed, c: "#0aac23" },
    { k: "In progress", n: o.status.inProgress, c: "#338ced" },
    { k: "Rejected by restaurant", n: o.status.rejected, c: "#d28e05" },
    { k: "Canceled or failed", n: o.status.canceled, c: "#eb6263" },
  ];
  const statusTotal = statusRows.reduce((s, r) => s + r.n, 0);
  const g = o.growth;
  const missing = [
    { n: need.pendingRestaurants, text: "restaurants waiting for your approval", href: "/admin/restaurants?status=PENDING_APPROVAL", urgent: true },
    { n: need.verifyRequests, text: "restaurant verification requests", href: "/admin/verifications", urgent: true },
    { n: need.creatorApps, text: "creator applications to review", href: "/admin/creators", urgent: true },
    { n: need.adRequests, text: "ad requests to approve", href: "/admin/ads", urgent: true },
    { n: need.adPayments, text: "ad payments to confirm", href: "/admin/ads", urgent: true },
    { n: need.overdue, text: "overdue invoices", href: "/admin/invoices?status=OVERDUE", urgent: true },
    { n: need.offline, text: "live restaurants switched to Offline (not taking orders)", href: "/admin/restaurants", urgent: false },
    { n: need.noReel, text: "live restaurants with no reel yet", href: "/admin/restaurants", urgent: false },
    { n: need.draftDishes, text: "dishes hidden because they have no photo", href: "/admin/restaurants", urgent: false },
  ].filter((x) => x.n > 0);
  const conv = steps[0].n ? Math.min(1, steps[4].n / steps[0].n) : 0;

  return (
    <div className="ceo min-h-dvh bg-[var(--c-bg)] text-[var(--c-text)]" data-testid="ceo-overview">
      <div className="mx-auto w-full max-w-7xl px-4 pb-16 pt-6 lg:px-8">
        {/* Header and filters */}
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-black tracking-tight">Overview</h1>
            <p className="text-sm text-[var(--c-muted)]">numnum at a glance · {dayLabel(o.today)} · Beirut time</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-xl border border-[var(--c-line)] bg-[var(--c-soft)] p-1">
              {RANGES.map((r) => (
                <Link key={r} href={q({ range: r === 30 ? null : r })} scroll={false} className={cn("rounded-lg px-3 py-1.5 text-sm font-bold", r === range ? "bg-[#d93d0b] text-white" : "text-[var(--c-text2)] hover:text-[var(--c-text)]")}>
                  {r} days
                </Link>
              ))}
            </div>
            <DayPicker day={day ?? o.today} today={o.today} />
          </div>
        </div>

        {/* Money: today, yesterday, a chosen day, this month */}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MoneyTile label="Today" m={o.todayM} cmp={o.yesterdayM} cmpLabel="vs yesterday" hero testid="ceo-today" />
          <MoneyTile label="Yesterday" m={o.yesterdayM} />
          {picked && day ? (
            <div className="relative">
              <MoneyTile label={dayLabel(day)} m={picked} cmp={pickedBefore ?? undefined} cmpLabel="vs same day last week" testid="ceo-picked" />
              <Link href={q({ day: null })} scroll={false} className="absolute end-3 top-3 rounded-full bg-[var(--c-soft2)] px-2 py-0.5 text-[11px] font-bold text-[var(--c-text2)] hover:bg-[var(--c-soft2)]">
                Clear
              </Link>
            </div>
          ) : (
            <MoneyTile label={`Last ${range} days`} m={o.period} cmp={o.prevPeriod} cmpLabel={`vs previous ${range} days`} />
          )}
          <MoneyTile label="This month so far" m={o.mtd} cmp={o.lastMtd} cmpLabel="vs same point last month" />
        </div>
        <p className="mt-2 text-xs text-[var(--c-muted)]">Tip: pick any day above, or tap a bar in the charts, to see what numnum earned that day.</p>

        {/* Live */}
        <h2 className="mb-3 mt-8 text-sm font-extrabold uppercase tracking-wider text-[var(--c-text2)]">Right now</h2>
        <LivePanel />

        {/* Money and orders over time */}
        <h2 className="mb-3 mt-8 text-sm font-extrabold uppercase tracking-wider text-[var(--c-text2)]">Last {range} days</h2>
        <div className="grid gap-3 lg:grid-cols-3">
          <Card title="Commission per day" sub={`${money(o.period.commissionCents)} in ${range} days`} className="lg:col-span-2">
            <DailyBars
              kind="money"
              selected={day ?? undefined}
              points={o.days.map((d) => ({ day: d.day, value: d.commissionCents, lines: [`Commission ${money(d.commissionCents)}`, `${d.orders} orders · ${money(d.gmvCents)} food sales`, ...(d.adCents ? [`Ads ${money(d.adCents)}`] : [])] }))}
            />
          </Card>
          <Card title="Revenue" sub={`Last ${range} days`}>
            <div className="text-4xl font-black tabular-nums">{money(revenue)}</div>
            <div className="mb-4 text-xs text-[var(--c-muted)]">numnum revenue</div>
            <dl className="space-y-2.5 text-sm">
              {[
                ["Commission", money(o.period.commissionCents)],
                ["Ads", money(o.period.adCents)],
                ["Food sales (before delivery)", money(o.period.gmvCents)],
                ["Average food order", money(avgOrder)],
                ["Commission per order", money(avgCommission)],
                ["Default commission rate", `${settings.defaultCommissionRateBps / 100}%`],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between border-b border-[var(--c-line)] pb-2 last:border-0">
                  <dt className="text-[var(--c-muted)]">{k}</dt>
                  <dd className="font-bold tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-3">
              <Delta now={revenue} before={o.prevPeriod.commissionCents + o.prevPeriod.adCents} label={`vs previous ${range} days`} />
            </div>
          </Card>

          <Card title="Orders per day" sub={`${o.period.orders} orders in ${range} days`} className="lg:col-span-2">
            <DailyBars kind="count" selected={day ?? undefined} points={o.days.map((d) => ({ day: d.day, value: d.orders, lines: [`${d.orders} orders`, `${d.completed} completed`] }))} />
          </Card>
          <Card title="How orders ended" sub={`Last ${range} days`}>
            <div className="flex items-center gap-4">
              <svg viewBox="0 0 36 36" className="h-24 w-24 -rotate-90">
                <circle cx="18" cy="18" r="15.9" fill="none" style={{ stroke: "var(--c-soft2)" }} strokeWidth="3.2" />
                <circle cx="18" cy="18" r="15.9" fill="none" stroke="#0aac23" strokeWidth="3.2" strokeLinecap="round" strokeDasharray={`${(o.fulfillment ?? 0) * 100} 100`} pathLength={100} />
              </svg>
              <div>
                <div className="text-3xl font-black tabular-nums">{o.fulfillment == null ? "–" : `${Math.round(o.fulfillment * 100)}%`}</div>
                <div className="text-xs text-[var(--c-muted)]">of finished orders were completed</div>
              </div>
            </div>
            <ul className="mt-4 space-y-2.5">
              {statusRows.map((r) => (
                <li key={r.k} className="text-sm">
                  <div className="flex justify-between">
                    <span className="flex items-center gap-2 text-[var(--c-text2)]">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: r.c }} />
                      {r.k}
                    </span>
                    <span className="font-bold tabular-nums">
                      {r.n} <span className="font-normal text-[var(--c-muted)]">{statusTotal ? `${Math.round((r.n / statusTotal) * 100)}%` : ""}</span>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Visitors per day" sub="Different phones and computers that opened numnum" className="lg:col-span-2">
            <DailyBars
              kind="count"
              selected={day ?? undefined}
              points={o.days.map((d) => ({ day: d.day, value: vMap.get(d.day)?.n ?? 0, lines: [`${vMap.get(d.day)?.n ?? 0} visitors`, `${vMap.get(d.day)?.fresh ?? 0} first-time`] }))}
            />
          </Card>
          <Card title="From visit to order" sub={`Share of visitors reaching each step · last ${range} days`}>
            <ul className="space-y-3">
              {steps.map((s, i) => (
                <li key={s.label}>
                  <div className="flex justify-between text-sm">
                    <span className="text-[var(--c-text2)]">{s.label}</span>
                    <span className="font-bold tabular-nums">
                      {s.n}
                      {i > 0 && steps[0].n > 0 && <span className="ms-1 text-xs font-normal text-[var(--c-muted)]">{Math.min(100, Math.round((s.n / steps[0].n) * 100))}%</span>}
                    </span>
                  </div>
                  <div className="mt-1 h-2 rounded-full bg-[var(--c-soft2)]">
                    <div className="h-2 rounded-full bg-[#e76624]" style={{ width: `${steps[0].n ? Math.min(100, Math.max(2, (s.n / steps[0].n) * 100)) : 0}%` }} />
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-sm">
              <b className="text-2xl font-black">{(conv * 100).toFixed(1)}%</b> <span className="text-[var(--c-muted)]">of visitors ordered</span>
            </p>
          </Card>
        </div>

        {/* Leaderboards */}
        <h2 className="mb-3 mt-8 text-sm font-extrabold uppercase tracking-wider text-[var(--c-text2)]">Top performers · last {range} days</h2>
        <div className="grid gap-3 lg:grid-cols-3">
          <Card title="Restaurants" sub="By commission, then orders">
            <ul className="space-y-3" data-testid="top-restaurants">
              {top.restaurants.map((r, i) => (
                <li key={r.id} className="flex items-center gap-3">
                  <Rank i={i} />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {r.logo ? <img src={r.logo} alt="" className="h-9 w-9 rounded-full object-cover" /> : <Store className="h-9 w-9 rounded-full bg-[var(--c-soft2)] p-2 text-[var(--c-muted)]" />}
                  <div className="min-w-0 flex-1">
                    <Link href={`/admin/restaurants/${r.id}`} className="block truncate font-bold hover:text-[var(--c-accent)]">
                      {r.name}
                    </Link>
                    <div className="text-[11px] text-[var(--c-muted)]">
                      {r.orders} orders · {compactNumber(r.views)} views · {money(r.sales)} food sales
                    </div>
                  </div>
                  <div className="text-end font-black tabular-nums">{money(r.commission)}</div>
                </li>
              ))}
              {!top.restaurants.length && <li className="text-sm text-[var(--c-muted)]">No live restaurants yet.</li>}
            </ul>
          </Card>
          <Card title="Reels" sub="By orders they brought, then views">
            <ul className="space-y-3" data-testid="top-reels">
              {top.reels.map((r, i) => (
                <li key={r.id} className="flex items-center gap-3">
                  <Rank i={i} />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {r.poster ? <img src={r.poster} alt="" className="h-12 w-9 rounded-md object-cover" /> : <Clapperboard className="h-12 w-9 rounded-md bg-[var(--c-soft2)] p-2 text-[var(--c-muted)]" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-bold">{r.dish}</div>
                    <div className="truncate text-[11px] text-[var(--c-muted)]">
                      {r.restaurant}
                      {r.creator ? ` · by ${r.creator}` : ""}
                    </div>
                  </div>
                  <div className="text-end text-xs">
                    <div className="font-black tabular-nums">
                      <ShoppingBag className="me-0.5 inline h-3 w-3" />
                      {r.orders}
                    </div>
                    <div className="text-[var(--c-muted)] tabular-nums">
                      <Eye className="me-0.5 inline h-3 w-3" />
                      {compactNumber(r.views)}
                    </div>
                  </div>
                </li>
              ))}
              {!top.reels.length && <li className="text-sm text-[var(--c-muted)]">No published reels yet.</li>}
            </ul>
          </Card>
          <Card title="Food creators" sub="By orders from their reels, then views">
            <ul className="space-y-3" data-testid="top-creators">
              {top.creators.map((c, i) => (
                <li key={c.id} className="flex items-center gap-3">
                  <Rank i={i} />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.avatar ? <img src={c.avatar} alt="" className="h-9 w-9 rounded-full object-cover" /> : <Users className="h-9 w-9 rounded-full bg-[var(--c-soft2)] p-2 text-[var(--c-muted)]" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-bold">{c.name}</div>
                    <div className="text-[11px] text-[var(--c-muted)]">
                      @{c.handle} · {c.reels} reels · {compactNumber(c.followers)} followers
                    </div>
                  </div>
                  <div className="text-end text-xs">
                    <div className="font-black tabular-nums">
                      <ShoppingBag className="me-0.5 inline h-3 w-3" />
                      {c.orders}
                    </div>
                    <div className="text-[var(--c-muted)] tabular-nums">
                      <Eye className="me-0.5 inline h-3 w-3" />
                      {compactNumber(c.views)}
                    </div>
                  </div>
                </li>
              ))}
              {!top.creators.length && <li className="text-sm text-[var(--c-muted)]">No approved creators yet.</li>}
            </ul>
          </Card>
        </div>

        {/* Growth */}
        <h2 className="mb-3 mt-8 text-sm font-extrabold uppercase tracking-wider text-[var(--c-text2)]">Growth · last {range} days vs the {range} before</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            { k: "New customer accounts", v: g.users, b: g.usersPrev, Icon: Users },
            { k: "New restaurants", v: g.rests, b: g.restsPrev, Icon: Store },
            { k: "New app installs", v: g.installs, b: g.installsPrev, Icon: Megaphone },
            { k: "Phones that ordered", v: g.buyers, b: null, Icon: ShoppingBag },
            { k: "App phones active", v: g.activeApps, b: null, Icon: BadgeCheck },
          ].map(({ k, v, b, Icon }) => (
            <div key={k} className="rounded-2xl border border-[var(--c-line)] bg-[var(--c-card)] p-4">
              <Icon className="h-5 w-5 text-[var(--c-accent)]" />
              <div className="mt-2 text-3xl font-black tabular-nums">{compactNumber(v)}</div>
              <div className="text-xs text-[var(--c-muted)]">{k}</div>
              {b != null && (
                <div className="mt-1">
                  <Delta now={v} before={b} label="vs before" />
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          <Card title="Where orders come from" sub={`Top areas · last ${range} days`}>
            <ul className="space-y-2.5">
              {o.topAreas.map((a) => (
                <li key={a.area} className="text-sm">
                  <div className="flex justify-between">
                    <span className="text-[var(--c-text2)]">{a.area}</span>
                    <span className="font-bold tabular-nums">{a.n}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-[var(--c-soft2)]">
                    <div className="h-1.5 rounded-full bg-[#e76624]" style={{ width: `${(a.n / Math.max(1, o.topAreas[0]?.n ?? 1)) * 100}%` }} />
                  </div>
                </li>
              ))}
              {!o.topAreas.length && <li className="text-sm text-[var(--c-muted)]">No orders yet.</li>}
            </ul>
          </Card>
          <Card title="Store apps" sub="Phones that opened the numnum app">
            <div className="grid grid-cols-2 gap-2 text-center" data-testid="app-stats">
              {[
                ["Android installs", apps.android.installs, `${apps.android.active} active · ${apps.android.newThisWeek} new this week`],
                ["iPhone installs", apps.ios.installs, `${apps.ios.active} active · ${apps.ios.newThisWeek} new this week`],
                ["Notifications on", apps.android.notifications + apps.ios.notifications, `${apps.android.notifications} Android · ${apps.ios.notifications} iPhone`],
                ["Logged-in app users", apps.loggedIn, `last ${apps.activeDays} days`],
              ].map(([k, v, s]) => (
                <div key={k as string} className="rounded-xl bg-[var(--c-soft)] p-3">
                  <div className="text-2xl font-black tabular-nums">{compactNumber(v as number)}</div>
                  <div className="text-xs font-semibold text-[var(--c-text2)]">{k}</div>
                  <div className="text-[10px] text-[var(--c-muted)]">{s}</div>
                </div>
              ))}
            </div>
          </Card>
          <Card title="Money to collect" sub="Commission invoices">
            <dl className="space-y-2.5 text-sm">
              {[
                ["Outstanding", money(o.receivable)],
                ["Overdue invoices", String(o.overdue)],
                ["Verified payments (all time)", money(o.verifiedCents)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between border-b border-[var(--c-line)] pb-2 last:border-0">
                  <dt className="text-[var(--c-muted)]">{k}</dt>
                  <dd className={cn("font-bold tabular-nums", k === "Overdue invoices" && o.overdue ? "text-[var(--c-down)]" : "")}>{v}</dd>
                </div>
              ))}
            </dl>
            <Link href="/admin/invoices" className="mt-3 inline-block text-sm font-bold text-[var(--c-accent)]">
              Open invoices →
            </Link>
          </Card>
        </div>

        {/* What you're missing */}
        <h2 className="mb-3 mt-8 text-sm font-extrabold uppercase tracking-wider text-[var(--c-text2)]">Needs your attention</h2>
        <div className="grid gap-3 lg:grid-cols-3">
          <Card title="To do and missed opportunities" className="lg:col-span-2">
            {missing.length ? (
              <ul className="grid gap-2 sm:grid-cols-2" data-testid="attention">
                {missing.map((m) => (
                  <li key={m.text}>
                    <Link href={m.href} className="flex items-center gap-3 rounded-xl bg-[var(--c-soft)] p-3 hover:bg-[var(--c-soft2)]">
                      <span className={cn("grid h-9 min-w-9 place-items-center rounded-lg px-2 text-base font-black", m.urgent ? "bg-[#d93d0b] text-white" : "bg-[var(--c-soft2)] text-[var(--c-text)]")}>{m.n}</span>
                      <span className="text-sm text-[var(--c-text2)]">{m.text}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--c-muted)]">Nothing waiting on you. 🎉</p>
            )}
          </Card>
          <Card title="Restaurants with no orders" sub={`Last ${range} days: call them`}>
            {quiet.length ? (
              <ul className="space-y-2 text-sm">
                {quiet.map((r) => (
                  <li key={r.id} className="flex justify-between gap-2">
                    <Link href={`/admin/restaurants/${r.id}`} className="truncate font-semibold hover:text-[var(--c-accent)]">
                      {r.displayName}
                    </Link>
                    <span className={cn("text-xs", r.orderingEnabled ? "text-[var(--c-muted)]" : "text-[var(--c-down)]")}>{r.orderingEnabled ? "online" : "offline"}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--c-muted)]">Every live restaurant got orders.</p>
            )}
          </Card>
        </div>

        {suspicious.length > 0 && (
          <Card title="Suspicious activity" sub={`≥${Math.round(settings.suspiciousRejectRate * 100)}% of orders rejected or not delivered (30 days, min 5), or customers disagreed 2+ times`} className="mt-3">
            <ul className="divide-y divide-[var(--c-line)] text-sm">
              {suspicious.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <Link href={`/admin/restaurants/${s.id}`} className="flex items-center gap-2 font-bold hover:text-[var(--c-accent)]">
                    <AlertTriangle className="h-4 w-4 text-[var(--c-down)]" /> {s.name}
                  </Link>
                  <span className="text-[var(--c-text2)]">
                    {s.total} orders · {s.rejected} rejected · {s.failed} not delivered · {s.contradicted} disputed · <b className="text-[var(--c-down)]">{Math.round(s.rate * 100)}%</b>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <p className="mt-6 flex items-center gap-1.5 text-xs text-[var(--c-muted)]">
          <CircleDollarSign className="h-3.5 w-3.5" /> Commission is counted on the day the order became billable. Voided commissions are left out.
        </p>
      </div>
    </div>
  );
}
