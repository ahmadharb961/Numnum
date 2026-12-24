import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { addDays, beirutDayStart, beirutToday } from "@/lib/ads";
import { LIVE_WINDOW_MS } from "./presence";

// The restaurant's own overview: money by day, live activity, busy hours, missed orders,
// best and weakest dishes, regulars and customers who stopped ordering, and tips.

const dayOf = (col: string) => Prisma.raw(`to_char(("${col}" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Beirut', 'YYYY-MM-DD')`);
const CUSTOMER = Prisma.raw(`coalesce(o."userId", o."customerPhone")`);
const LIVE_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "READY_FOR_PICKUP"] as const;

export type RMoney = { salesCents: number; orders: number; completed: number; avgCents: number; newCustomers: number };

async function money(rid: string, from: Date, to: Date): Promise<RMoney> {
  const [agg, completed, fresh] = await Promise.all([
    prisma.order.count({ where: { restaurantId: rid, createdAt: { gte: from, lt: to } } }),
    prisma.order.aggregate({ where: { restaurantId: rid, status: "COMPLETED", createdAt: { gte: from, lt: to } }, _sum: { totalCents: true }, _count: true }),
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT ${CUSTOMER} AS c, min(o."createdAt") AS first FROM orders o WHERE o."restaurantId" = ${rid} AND o.status = 'COMPLETED' GROUP BY 1
      ) x WHERE x.first >= ${from} AND x.first < ${to}`,
  ]);
  const sales = completed._sum.totalCents ?? 0;
  return { salesCents: sales, orders: agg, completed: completed._count, avgCents: completed._count ? Math.round(sales / completed._count) : 0, newCustomers: fresh[0]?.n ?? 0 };
}

export async function restoDayMoney(rid: string, ymd: string) {
  return money(rid, beirutDayStart(ymd), beirutDayStart(addDays(ymd, 1)));
}

/** Everything on the restaurant overview for the last `range` days. */
export async function restoOverview(rid: string, range: number, now = new Date()) {
  const today = beirutToday(now);
  const first = addDays(today, -(range - 1));
  const from = beirutDayStart(first);
  const prevFrom = beirutDayStart(addDays(first, -range));
  const tomorrow = beirutDayStart(addDays(today, 1));
  const monthStart = `${today.slice(0, 7)}-01`;
  const [y, m] = today.split("-").map(Number);
  const lastMonthStart = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
  const lastMonthSame = addDays(lastMonthStart, Number(today.slice(8)));

  const [todayM, yesterdayM, mtd, lastMtd, period, prevPeriod, days, heat, outcome, brought, dishes, regulars, lapsed, commissionMonth, times, nextInvoice] = await Promise.all([
    money(rid, beirutDayStart(today), tomorrow),
    money(rid, beirutDayStart(addDays(today, -1)), beirutDayStart(today)),
    money(rid, beirutDayStart(monthStart), tomorrow),
    money(rid, beirutDayStart(lastMonthStart), beirutDayStart(lastMonthSame)),
    money(rid, from, tomorrow),
    money(rid, prevFrom, from),
    prisma.$queryRaw<{ day: string; n: number; done: number; sales: number }[]>`
      SELECT ${dayOf("createdAt")} AS day, count(*)::int AS n, count(*) FILTER (WHERE status = 'COMPLETED')::int AS done,
        coalesce(sum("totalCents") FILTER (WHERE status = 'COMPLETED'), 0)::int AS sales
      FROM orders WHERE "restaurantId" = ${rid} AND "createdAt" >= ${from} GROUP BY 1`,
    prisma.$queryRaw<{ dow: number; hour: number; n: number }[]>`
      SELECT extract(isodow FROM ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Beirut')::int AS dow,
        extract(hour FROM ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Beirut')::int AS hour, count(*)::int AS n
      FROM orders WHERE "restaurantId" = ${rid} AND "createdAt" >= ${beirutDayStart(addDays(today, -89))} GROUP BY 1, 2`,
    prisma.$queryRaw<{ status: string; n: number; total: number; accept: number | null; promised: number | null; took: number | null }[]>`
      SELECT status::text, count(*)::int AS n, coalesce(sum("totalCents"), 0)::int AS total,
        avg(extract(epoch FROM ("acceptedAt" - "createdAt"))) FILTER (WHERE "acceptedAt" IS NOT NULL) AS accept,
        avg("estimatedMinutes") FILTER (WHERE status = 'COMPLETED' AND NOT "autoCompleted" AND "estimatedMinutes" IS NOT NULL) AS promised,
        avg(extract(epoch FROM ("completedAt" - "acceptedAt")) / 60) FILTER (WHERE status = 'COMPLETED' AND NOT "autoCompleted" AND "acceptedAt" IS NOT NULL) AS took
      FROM orders WHERE "restaurantId" = ${rid} AND "createdAt" >= ${from} GROUP BY 1`,
    prisma.commissionEvent.aggregate({ where: { restaurantId: rid, status: { not: "VOIDED" }, order: { status: "COMPLETED", createdAt: { gte: from, lt: tomorrow } } }, _sum: { baseCents: true, commissionCents: true } }),
    prisma.$queryRaw<{ id: string; name: string; image: string | null; qty: number; sales: number; views: number }[]>`
      SELECT m.id, m.name, (SELECT coalesce(a."thumbUrl", a.url) FROM menu_item_images i JOIN media_assets a ON a.id = i."assetId" WHERE i."menuItemId" = m.id ORDER BY i."isMain" DESC, i."sortOrder" LIMIT 1) AS image,
        coalesce(s.qty, 0)::int AS qty, coalesce(s.sales, 0)::int AS sales, coalesce(v.n, 0)::int AS views
      FROM menu_items m
      LEFT JOIN (SELECT oi."menuItemId", sum(oi.quantity) AS qty, sum(oi."lineTotalCents") AS sales FROM order_items oi JOIN orders o ON o.id = oi."orderId"
        WHERE o."restaurantId" = ${rid} AND o.status = 'COMPLETED' AND o."createdAt" >= ${from} GROUP BY 1) s ON s."menuItemId" = m.id
      LEFT JOIN (SELECT "menuItemId", count(*) AS n FROM analytics_events WHERE type = 'product_opened' AND "restaurantId" = ${rid} AND "createdAt" >= ${from} GROUP BY 1) v ON v."menuItemId" = m.id
      WHERE m."restaurantId" = ${rid} AND NOT m.archived`,
    prisma.$queryRaw<{ name: string; phone: string; orders: number; spent: number; last: Date }[]>`
      SELECT (array_agg(o."customerName" ORDER BY o."createdAt" DESC))[1] AS name, (array_agg(o."customerPhone" ORDER BY o."createdAt" DESC))[1] AS phone,
        count(*)::int AS orders, sum(o."totalCents")::int AS spent, max(o."createdAt") AS last
      FROM orders o WHERE o."restaurantId" = ${rid} AND o.status = 'COMPLETED'
      GROUP BY ${CUSTOMER} ORDER BY count(*) DESC, sum(o."totalCents") DESC LIMIT 8`,
    prisma.$queryRaw<{ name: string; phone: string; orders: number; last: Date }[]>`
      SELECT (array_agg(o."customerName" ORDER BY o."createdAt" DESC))[1] AS name, (array_agg(o."customerPhone" ORDER BY o."createdAt" DESC))[1] AS phone,
        count(*)::int AS orders, max(o."createdAt") AS last
      FROM orders o WHERE o."restaurantId" = ${rid} AND o.status = 'COMPLETED'
      GROUP BY ${CUSTOMER} HAVING count(*) >= 3 AND max(o."createdAt") < ${new Date(now.getTime() - 30 * 86_400_000)}
      ORDER BY count(*) DESC LIMIT 20`,
    prisma.commissionEvent.aggregate({ where: { restaurantId: rid, status: { not: "VOIDED" }, createdAt: { gte: beirutDayStart(monthStart) } }, _sum: { commissionCents: true } }),
    prisma.$queryRaw<{ accept: number | null; took: number | null; promised: number | null }[]>`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("acceptedAt" - "createdAt")) / 60) FILTER (WHERE "acceptedAt" IS NOT NULL) AS accept,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("completedAt" - "acceptedAt")) / 60) FILTER (WHERE status = 'COMPLETED' AND NOT "autoCompleted" AND "acceptedAt" IS NOT NULL AND "completedAt" IS NOT NULL) AS took,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY "estimatedMinutes") FILTER (WHERE status = 'COMPLETED' AND NOT "autoCompleted" AND "acceptedAt" IS NOT NULL AND "completedAt" IS NOT NULL AND "estimatedMinutes" IS NOT NULL) AS promised
      FROM orders WHERE "restaurantId" = ${rid} AND "createdAt" >= ${from}`,
    prisma.invoice.findFirst({ where: { restaurantId: rid, status: { notIn: ["PAID", "DRAFT"] } }, orderBy: { dueDate: "asc" }, select: { dueDate: true, totalDueCents: true, paidCents: true, number: true } }),
  ]);

  // Day series
  const dMap = new Map(days.map((d) => [d.day, d]));
  const series = [] as { day: string; orders: number; completed: number; sales: number }[];
  for (let d = first; d <= today; d = addDays(d, 1)) series.push({ day: d, orders: dMap.get(d)?.n ?? 0, completed: dMap.get(d)?.done ?? 0, sales: dMap.get(d)?.sales ?? 0 });

  // Outcomes
  const st = (s: string[]) => outcome.filter((x) => s.includes(x.status));
  const sum = (rows: typeof outcome, k: "n" | "total") => rows.reduce((a, r) => a + r[k], 0);
  const placed = sum(outcome, "n");
  const done = outcome.find((x) => x.status === "COMPLETED");
  const missed = st(["REJECTED", "FAILED"]);
  const canceled = st(["CANCELED"]);

  // Dishes
  const viewed = dishes.filter((d) => d.views > 0 || d.qty > 0);
  const topDishes = [...dishes].filter((d) => d.qty > 0).sort((a, b) => b.qty - a.qty || b.sales - a.sales).slice(0, 5);
  const lookNoOrder = dishes.filter((d) => d.views >= 5 && d.qty / d.views < 0.1).sort((a, b) => b.views - a.views).slice(0, 5);
  const neverSold = range >= 30 ? dishes.filter((d) => d.qty === 0).length : 0;

  return {
    today,
    range,
    todayM,
    yesterdayM,
    mtd,
    lastMtd,
    period,
    prevPeriod,
    series,
    heat,
    outcome: {
      placed,
      completed: done?.n ?? 0,
      rejected: sum(st(["REJECTED"]), "n"),
      failed: sum(st(["FAILED"]), "n"),
      canceled: sum(canceled, "n"),
      inProgress: sum(st([...LIVE_STATUSES]), "n"),
      acceptMin: times[0]?.accept ?? null,
      promisedMin: times[0]?.promised ?? null,
      tookMin: times[0]?.took ?? null,
      missedOrders: sum(missed, "n"),
      missedCents: sum(missed, "total"),
    },
    brought: { baseCents: brought._sum.baseCents ?? 0, commissionCents: brought._sum.commissionCents ?? 0 },
    topDishes,
    lookNoOrder,
    neverSold,
    viewedDishes: viewed.length,
    regulars,
    lapsed,
    commissionMonthCents: commissionMonth._sum.commissionCents ?? 0,
    nextInvoice: nextInvoice ? { dueDate: nextInvoice.dueDate, dueCents: Math.max(0, nextInvoice.totalDueCents - nextInvoice.paidCents), number: nextInvoice.number } : null,
  };
}

export type RestoOverview = Awaited<ReturnType<typeof restoOverview>>;

/** The busiest (weekday, hour) slots over the last 90 days, from the heat grid. */
export function busySlots(heat: { dow: number; hour: number; n: number }[], k = 6) {
  return [...heat].sort((a, b) => b.n - a.n).slice(0, k).filter((x) => x.n >= 2);
}

/** On/Offline switches in the last 14 days (fetched in parallel with the rest of the overview). */
export async function offlineLog(rid: string, now = new Date()) {
  const since = new Date(now.getTime() - 14 * 86_400_000);
  const [logs, before] = await Promise.all([
    prisma.auditLog.findMany({ where: { entityType: "restaurant", entityId: rid, action: { in: ["ordering.online", "ordering.offline"] }, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { action: true, createdAt: true } }),
    prisma.auditLog.findFirst({ where: { entityType: "restaurant", entityId: rid, action: { in: ["ordering.online", "ordering.offline"] }, createdAt: { lt: since } }, orderBy: { createdAt: "desc" }, select: { action: true } }),
  ]);
  return { since, logs, startedOffline: before?.action === "ordering.offline" };
}

/** Times in the last 14 days the restaurant was Offline during one of its busiest hours. */
export function offlineInBusyHours(log: Awaited<ReturnType<typeof offlineLog>>, heat: { dow: number; hour: number; n: number }[], now = new Date()) {
  const busy = busySlots(heat);
  if (!busy.length) return [];
  const { since, logs } = log;
  // Offline intervals
  const intervals: { from: Date; to: Date }[] = [];
  let off: Date | null = log.startedOffline ? since : null;
  for (const l of logs) {
    const at = new Date(l.createdAt);
    if (l.action === "ordering.offline" && !off) off = at;
    if (l.action === "ordering.online" && off) {
      intervals.push({ from: off, to: at });
      off = null;
    }
  }
  if (off) intervals.push({ from: off, to: now });
  const busyKey = new Set(busy.map((b) => `${b.dow}-${b.hour}`));
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", weekday: "short", hour: "numeric", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" });
  const hits = new Map<string, { at: Date; dow: number; hour: number }>();
  for (const iv of intervals) {
    for (let t = new Date(Math.ceil(iv.from.getTime() / 3_600_000) * 3_600_000 - 3_600_000); t < iv.to; t = new Date(t.getTime() + 3_600_000)) {
      const end = new Date(t.getTime() + 3_600_000);
      const overlap = Math.min(end.getTime(), iv.to.getTime()) - Math.max(t.getTime(), iv.from.getTime());
      if (overlap < 30 * 60_000) continue; // offline at least half of that hour
      const parts = Object.fromEntries(fmt.formatToParts(t).map((p) => [p.type, p.value]));
      const dow = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday) + 1;
      const hour = Number(parts.hour);
      if (busyKey.has(`${dow}-${hour}`)) hits.set(`${parts.year}${parts.month}${parts.day}-${hour}`, { at: t, dow, hour });
    }
  }
  return [...hits.values()].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 4).map((h) => ({ ...h, usual: heat.find((x) => x.dow === h.dow && x.hour === h.hour)?.n ?? 0 }));
}

/** Live strip for the restaurant: people on its page or watching its reels now, and its open orders. */
export async function restoLive(rid: string, slug: string, now = new Date()) {
  const since = new Date(now.getTime() - LIVE_WINDOW_MS);
  const itemIds = (await prisma.menuItem.findMany({ where: { restaurantId: rid, archived: false }, select: { id: true } })).map((i) => i.id);
  const [onPage, watching, counts, latest] = await Promise.all([
    prisma.visitor.count({ where: { lastSeenAt: { gte: since }, OR: [{ path: `/r/${slug}` }, { path: { startsWith: `/r/${slug}/` } }, ...(itemIds.length ? [{ path: { in: itemIds.map((id) => `/item/${id}`) } }] : [])] } }),
    prisma.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT v."viewerKey")::int AS n FROM reel_views v JOIN reels x ON x.id = v."reelId" WHERE x."restaurantId" = ${rid} AND v."createdAt" >= ${new Date(now.getTime() - 120_000)}`,
    prisma.order.groupBy({ by: ["status"], where: { restaurantId: rid, status: { in: [...LIVE_STATUSES] } }, _count: true }),
    prisma.order.findMany({ where: { restaurantId: rid }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, reference: true, status: true, totalCents: true, currency: true, createdAt: true, fulfillment: true, customerName: true } }),
  ]);
  const c = (s: string[]) => counts.filter((x) => s.includes(x.status)).reduce((a, x) => a + x._count, 0);
  return {
    onPage,
    watching: watching[0]?.n ?? 0,
    waiting: c(["PLACED"]),
    kitchen: c(["ACCEPTED", "PREPARING"]),
    onTheWay: c(["OUT_FOR_DELIVERY", "READY_FOR_PICKUP"]),
    latest: latest.map((o) => ({ ...o, createdAt: o.createdAt.toISOString() })),
  };
}

/** The six quick extras: top extras, dishes ordered together, menu score, badges, goal progress, comparison. */
export async function restoExtras(rid: string, range: number, now = new Date()) {
  const today = beirutToday(now);
  const from = beirutDayStart(addDays(today, -(range - 1)));
  const week = new Date(now.getTime() - 7 * 86_400_000);
  const d30 = new Date(now.getTime() - 30 * 86_400_000);
  const monthStart = beirutDayStart(`${today.slice(0, 7)}-01`);
  const [extras, pairs, items, reelItems, weekOrders, restaurant, month, mine, everyone] = await Promise.all([
    prisma.$queryRaw<{ name: string; n: number }[]>`
      SELECT c."optionName" AS name, sum(oi.quantity)::int AS n
      FROM order_item_customizations c JOIN order_items oi ON oi.id = c."orderItemId" JOIN orders o ON o.id = oi."orderId"
      WHERE o."restaurantId" = ${rid} AND o.status = 'COMPLETED' AND o."createdAt" >= ${from}
      GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
    prisma.$queryRaw<{ a: string; b: string; n: number }[]>`
      SELECT x.name AS a, y.name AS b, count(DISTINCT x."orderId")::int AS n
      FROM order_items x JOIN order_items y ON y."orderId" = x."orderId" AND x.name < y.name
      JOIN orders o ON o.id = x."orderId"
      WHERE o."restaurantId" = ${rid} AND o.status = 'COMPLETED' AND o."createdAt" >= ${from}
      GROUP BY 1, 2 HAVING count(DISTINCT x."orderId") >= 2 ORDER BY 3 DESC LIMIT 4`,
    prisma.menuItem.findMany({ where: { restaurantId: rid, archived: false }, select: { id: true, description: true, _count: { select: { images: true, customizations: true } } } }),
    prisma.reel.findMany({ where: { restaurantId: rid, status: "READY", visibility: "PUBLISHED" }, select: { menuItemId: true }, distinct: ["menuItemId"] }),
    prisma.order.findMany({ where: { restaurantId: rid, createdAt: { gte: week } }, select: { status: true, createdAt: true, acceptedAt: true } }),
    prisma.restaurant.findUnique({ where: { id: rid }, select: { ratingAvg: true, ratingCount: true, goalKind: true, goalTarget: true, currency: true } }),
    prisma.order.aggregate({ where: { restaurantId: rid, status: "COMPLETED", createdAt: { gte: monthStart } }, _sum: { totalCents: true }, _count: true }),
    compareRow(rid, d30),
    compareRow(null, d30),
  ]);

  // Menu score: photo, description, reel and options per dish.
  const withReel = new Set(reelItems.map((r) => r.menuItemId));
  const total = items.length || 1;
  const parts = {
    photos: items.filter((i) => i._count.images > 0).length,
    descriptions: items.filter((i) => (i.description ?? "").trim().length >= 15).length,
    reels: items.filter((i) => withReel.has(i.id)).length,
    options: items.filter((i) => i._count.customizations > 0).length,
  };
  const score = items.length ? Math.round(((parts.photos * 0.4 + parts.descriptions * 0.25 + parts.reels * 0.25 + parts.options * 0.1) / total) * 100) : 0;

  // Badges from the last 7 days and the rating.
  const accepted = weekOrders.filter((o) => o.acceptedAt);
  const badges: { key: string; title: string; sub: string }[] = [];
  if (accepted.length >= 3 && accepted.every((o) => o.acceptedAt!.getTime() - o.createdAt.getTime() <= 3 * 60_000)) badges.push({ key: "fast", title: "Fast responder", sub: "Every order accepted in under 3 minutes this week" });
  if (weekOrders.length >= 3 && !weekOrders.some((o) => o.status === "REJECTED")) badges.push({ key: "reliable", title: "Always says yes", sub: "No rejected orders in 7 days" });
  if ((restaurant?.ratingCount ?? 0) >= 5 && (restaurant?.ratingAvg ?? 0) >= 4.5) badges.push({ key: "loved", title: "Customers love you", sub: "Rated 4.5★ or more" });
  if (weekOrders.filter((o) => o.status === "COMPLETED").length >= 20) badges.push({ key: "busy", title: "On fire", sub: "20+ completed orders this week" });

  const goal =
    restaurant?.goalKind && restaurant.goalTarget
      ? { kind: restaurant.goalKind as "ORDERS" | "SALES", target: restaurant.goalTarget, current: restaurant.goalKind === "ORDERS" ? month._count : month._sum.totalCents ?? 0 }
      : null;

  return { extras, pairs, menu: { score, total: items.length, ...parts }, badges, goal, compare: { mine, everyone } };
}

/** Accept time, average order and rejection rate for one restaurant, or the average across live restaurants. */
async function compareRow(rid: string | null, since: Date) {
  const rows = await prisma.$queryRaw<{ accept: number | null; avg: number | null; rejected: number; finished: number; restaurants: number }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("acceptedAt" - "createdAt")) / 60) FILTER (WHERE "acceptedAt" IS NOT NULL) AS accept,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY "totalCents") FILTER (WHERE status = 'COMPLETED' AND currency = 'USD') AS avg,
      count(*) FILTER (WHERE status = 'REJECTED')::int AS rejected,
      count(*) FILTER (WHERE status IN ('COMPLETED', 'REJECTED', 'CANCELED', 'FAILED'))::int AS finished,
      count(DISTINCT "restaurantId")::int AS restaurants
    FROM orders WHERE "createdAt" >= ${since} AND (${rid}::text IS NULL OR "restaurantId" = ${rid})`;
  const r = rows[0];
  return { acceptMin: r?.accept ?? null, avgCents: r?.avg != null ? Math.round(r.avg) : null, rejectRate: r && r.finished ? r.rejected / r.finished : null, restaurants: r?.restaurants ?? 0 };
}

export type RestoExtras = Awaited<ReturnType<typeof restoExtras>>;
