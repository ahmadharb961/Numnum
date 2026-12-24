import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { addDays, beirutDayStart, beirutToday } from "@/lib/ads";

// Everything on the owner's overview, by Beirut day. Commission = what numnum earns on billable
// orders (voided ones excluded); ad revenue = ads paid in advance by Whish.

const day = (col: string) => Prisma.raw(`to_char(("${col}" AT TIME ZONE 'UTC') AT TIME ZONE ${"'Asia/Beirut'"}, 'YYYY-MM-DD')`);

export type DayPoint = { day: string; commissionCents: number; gmvCents: number; orders: number; completed: number; adCents: number };

async function money(from: Date, to: Date) {
  const [c, a, o] = await Promise.all([
    prisma.commissionEvent.aggregate({ where: { status: { not: "VOIDED" }, createdAt: { gte: from, lt: to } }, _sum: { commissionCents: true, baseCents: true }, _count: true }),
    prisma.adCampaign.aggregate({ where: { paidAt: { gte: from, lt: to }, status: { not: "REJECTED" } }, _sum: { priceCents: true } }),
    prisma.order.count({ where: { createdAt: { gte: from, lt: to } } }),
  ]);
  return { commissionCents: c._sum.commissionCents ?? 0, gmvCents: c._sum.baseCents ?? 0, billable: c._count, adCents: a._sum.priceCents ?? 0, orders: o };
}

export async function dayMoney(ymd: string) {
  return money(beirutDayStart(ymd), beirutDayStart(addDays(ymd, 1)));
}

export async function ceoOverview(rangeDays: number, now = new Date()) {
  const today = beirutToday(now);
  const first = addDays(today, -(rangeDays - 1));
  const from = beirutDayStart(first);
  const prevFrom = beirutDayStart(addDays(first, -rangeDays));
  const tomorrow = beirutDayStart(addDays(today, 1));
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthStart = (() => {
    const [y, m] = today.split("-").map(Number);
    return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
  })();
  // Same number of days into last month, for a fair month-to-date comparison.
  const dom = Number(today.slice(8));
  const lastMonthSameDay = addDays(lastMonthStart, dom);

  const [todayM, yesterdayM, mtd, lastMtd, period, prevPeriod, commissionDays, orderDays, adDays, statuses, topRestaurants, topAreas, growth, receivable, overdue, verified] = await Promise.all([
    money(beirutDayStart(today), tomorrow),
    money(beirutDayStart(addDays(today, -1)), beirutDayStart(today)),
    money(beirutDayStart(monthStart), tomorrow),
    money(beirutDayStart(lastMonthStart), beirutDayStart(lastMonthSameDay)),
    money(from, tomorrow),
    money(prevFrom, from),
    prisma.$queryRaw<{ day: string; c: number; g: number }[]>`
      SELECT ${day("createdAt")} AS day, coalesce(sum("commissionCents"), 0)::int AS c, coalesce(sum("baseCents"), 0)::int AS g
      FROM commission_events WHERE status <> 'VOIDED' AND "createdAt" >= ${from} GROUP BY 1`,
    prisma.$queryRaw<{ day: string; n: number; done: number }[]>`
      SELECT ${day("createdAt")} AS day, count(*)::int AS n, count(*) FILTER (WHERE status = 'COMPLETED')::int AS done
      FROM orders WHERE "createdAt" >= ${from} GROUP BY 1`,
    prisma.$queryRaw<{ day: string; a: number }[]>`
      SELECT ${day("paidAt")} AS day, coalesce(sum("priceCents"), 0)::int AS a
      FROM ad_campaigns WHERE "paidAt" >= ${from} AND status <> 'REJECTED' GROUP BY 1`,
    prisma.order.groupBy({ by: ["status"], where: { createdAt: { gte: from } }, _count: true }),
    prisma.$queryRaw<{ id: string; name: string; c: number; n: number }[]>`
      SELECT r.id, r."displayName" AS name, coalesce(sum(e."commissionCents"), 0)::int AS c, count(*)::int AS n
      FROM commission_events e JOIN restaurants r ON r.id = e."restaurantId"
      WHERE e.status <> 'VOIDED' AND e."createdAt" >= ${from}
      GROUP BY r.id, r."displayName" ORDER BY c DESC LIMIT 5`,
    prisma.$queryRaw<{ area: string; n: number }[]>`
      SELECT coalesce(nullif(trim(o."deliveryArea"), ''), r.area, r.city, 'Unknown') AS area, count(*)::int AS n
      FROM orders o JOIN restaurants r ON r.id = o."restaurantId"
      WHERE o."createdAt" >= ${from} GROUP BY 1 ORDER BY n DESC LIMIT 5`,
    Promise.all([
      prisma.user.count({ where: { createdAt: { gte: from } } }),
      prisma.user.count({ where: { createdAt: { gte: prevFrom, lt: from } } }),
      prisma.restaurant.count({ where: { createdAt: { gte: from } } }),
      prisma.restaurant.count({ where: { createdAt: { gte: prevFrom, lt: from } } }),
      prisma.appDevice.count({ where: { firstSeenAt: { gte: from } } }),
      prisma.appDevice.count({ where: { firstSeenAt: { gte: prevFrom, lt: from } } }),
      prisma.appDevice.count({ where: { lastSeenAt: { gte: from } } }),
      prisma.order.findMany({ where: { createdAt: { gte: from }, deviceKey: { not: null } }, distinct: ["deviceKey"], select: { deviceKey: true } }).then((r) => r.length),
    ]),
    prisma.invoice.findMany({ where: { status: { notIn: ["PAID", "DRAFT"] } }, select: { totalDueCents: true, paidCents: true } }).then((l) => l.reduce((s, i) => s + Math.max(0, i.totalDueCents - i.paidCents), 0)),
    prisma.invoice.count({ where: { status: "OVERDUE" } }),
    prisma.payment.aggregate({ where: { status: "APPROVED" }, _sum: { verifiedAmountCents: true } }),
  ]);

  const cMap = new Map(commissionDays.map((d) => [d.day, d]));
  const oMap = new Map(orderDays.map((d) => [d.day, d]));
  const aMap = new Map(adDays.map((d) => [d.day, d.a]));
  const days: DayPoint[] = [];
  for (let d = first; d <= today; d = addDays(d, 1)) {
    days.push({ day: d, commissionCents: cMap.get(d)?.c ?? 0, gmvCents: cMap.get(d)?.g ?? 0, orders: oMap.get(d)?.n ?? 0, completed: oMap.get(d)?.done ?? 0, adCents: aMap.get(d) ?? 0 });
  }
  const count = (s: string[]) => statuses.filter((x) => s.includes(x.status)).reduce((n, x) => n + x._count, 0);
  const status = {
    completed: count(["COMPLETED"]),
    inProgress: count(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "READY_FOR_PICKUP"]),
    rejected: count(["REJECTED"]),
    canceled: count(["CANCELED", "FAILED"]),
  };
  const closed = status.completed + status.rejected + status.canceled;
  const [users, usersPrev, rests, restsPrev, installs, installsPrev, activeApps, buyers] = growth;
  return {
    today,
    rangeDays,
    todayM,
    yesterdayM,
    mtd,
    lastMtd,
    period,
    prevPeriod,
    days,
    status,
    fulfillment: closed ? status.completed / closed : null,
    topRestaurants,
    topAreas,
    growth: { users, usersPrev, rests, restsPrev, installs, installsPrev, activeApps, buyers },
    receivable,
    overdue,
    verifiedCents: verified._sum.verifiedAmountCents ?? 0,
  };
}

export type CeoOverview = Awaited<ReturnType<typeof ceoOverview>>;

/** "What you're missing": things waiting on the owner, and gaps that cost orders. */
export async function attention() {
  const [pendingRestaurants, creatorApps, adRequests, adPayments, overdue, offline, noReel, draftDishes, verifyRequests] = await Promise.all([
    prisma.restaurant.count({ where: { status: "PENDING_APPROVAL" } }),
    prisma.creator.count({ where: { status: "PENDING" } }),
    prisma.adCampaign.count({ where: { status: "REQUESTED" } }),
    prisma.adCampaign.count({ where: { status: "AWAITING_PAYMENT", paymentSubmittedAt: { not: null } } }),
    prisma.invoice.count({ where: { status: "OVERDUE" } }),
    prisma.restaurant.count({ where: { status: "ACTIVE", orderingEnabled: false } }),
    prisma.restaurant.count({ where: { status: "ACTIVE", reels: { none: { visibility: "PUBLISHED" } } } }),
    prisma.menuItem.count({ where: { archived: false, images: { none: {} }, restaurant: { status: "ACTIVE" } } }),
    prisma.restaurant.count({ where: { verificationStatus: "PENDING" } }),
  ]);
  return { pendingRestaurants, creatorApps, adRequests, adPayments, overdue, offline, noReel, draftDishes, verifyRequests };
}

/** Restaurants that got no order at all in the period (active ones only). */
export async function quietRestaurants(from: Date) {
  return prisma.restaurant.findMany({
    where: { status: "ACTIVE", orders: { none: { createdAt: { gte: from } } } },
    select: { id: true, displayName: true, orderingEnabled: true },
    orderBy: { displayName: "asc" },
    take: 6,
  });
}

/** Leaderboards for the period: restaurants, reels and creators by orders, views and money. */
export async function leaders(from: Date) {
  const [restaurants, reels, creators] = await Promise.all([
    prisma.$queryRaw<{ id: string; name: string; slug: string; logo: string | null; orders: number; completed: number; sales: number; commission: number; views: number }[]>`
      SELECT r.id, r."displayName" AS name, r.slug, r."logoUrl" AS logo,
        coalesce(o.n, 0)::int AS orders, coalesce(o.done, 0)::int AS completed,
        coalesce(c.g, 0)::int AS sales, coalesce(c.c, 0)::int AS commission, coalesce(v.n, 0)::int AS views
      FROM restaurants r
      LEFT JOIN (SELECT "restaurantId", count(*) AS n, count(*) FILTER (WHERE status = 'COMPLETED') AS done FROM orders WHERE "createdAt" >= ${from} GROUP BY 1) o ON o."restaurantId" = r.id
      LEFT JOIN (SELECT "restaurantId", sum("commissionCents") AS c, sum("baseCents") AS g FROM commission_events WHERE status <> 'VOIDED' AND "createdAt" >= ${from} GROUP BY 1) c ON c."restaurantId" = r.id
      LEFT JOIN (SELECT x."restaurantId", count(*) AS n FROM reel_views w JOIN reels x ON x.id = w."reelId" WHERE w."createdAt" >= ${from} GROUP BY 1) v ON v."restaurantId" = r.id
      WHERE r.status = 'ACTIVE'
      ORDER BY coalesce(c.c, 0) DESC, coalesce(o.n, 0) DESC, coalesce(v.n, 0) DESC LIMIT 5`,
    prisma.$queryRaw<{ id: string; poster: string | null; dish: string; restaurant: string; creator: string | null; views: number; orders: number; likes: number }[]>`
      SELECT x.id, x."posterUrl" AS poster, m.name AS dish, r."displayName" AS restaurant, cr."displayName" AS creator,
        coalesce(v.n, 0)::int AS views, coalesce(o.n, 0)::int AS orders, x."likeCount" AS likes
      FROM reels x
      JOIN menu_items m ON m.id = x."menuItemId"
      JOIN restaurants r ON r.id = x."restaurantId"
      LEFT JOIN creators cr ON cr.id = x."creatorId"
      LEFT JOIN (SELECT "reelId", count(*) AS n FROM reel_views WHERE "createdAt" >= ${from} GROUP BY 1) v ON v."reelId" = x.id
      LEFT JOIN (SELECT e.rid AS "reelId", count(*) AS n FROM (
          SELECT jsonb_array_elements_text(coalesce(data->'reelIds', '[]'::jsonb)) AS rid FROM analytics_events
          WHERE type = 'order_placed' AND "createdAt" >= ${from} AND jsonb_typeof(data->'reelIds') = 'array') e GROUP BY 1) o ON o."reelId" = x.id
      WHERE x.visibility = 'PUBLISHED'
      ORDER BY coalesce(o.n, 0) DESC, coalesce(v.n, 0) DESC LIMIT 5`,
    prisma.$queryRaw<{ id: string; name: string; handle: string; avatar: string | null; followers: number; reels: number; views: number; orders: number }[]>`
      SELECT c.id, c."displayName" AS name, c.handle, c."avatarUrl" AS avatar, c."followerCount" AS followers,
        (SELECT count(*) FROM reels x WHERE x."creatorId" = c.id AND x.visibility = 'PUBLISHED')::int AS reels,
        coalesce(v.n, 0)::int AS views, coalesce(o.n, 0)::int AS orders
      FROM creators c
      LEFT JOIN (SELECT x."creatorId", count(*) AS n FROM reel_views w JOIN reels x ON x.id = w."reelId" WHERE w."createdAt" >= ${from} AND x."creatorId" IS NOT NULL GROUP BY 1) v ON v."creatorId" = c.id
      LEFT JOIN (SELECT x."creatorId", count(*) AS n FROM (
          SELECT jsonb_array_elements_text(coalesce(data->'reelIds', '[]'::jsonb)) AS rid FROM analytics_events
          WHERE type = 'order_placed' AND "createdAt" >= ${from} AND jsonb_typeof(data->'reelIds') = 'array') e
          JOIN reels x ON x.id = e.rid WHERE x."creatorId" IS NOT NULL GROUP BY 1) o ON o."creatorId" = c.id
      WHERE c.status = 'APPROVED'
      ORDER BY coalesce(o.n, 0) DESC, coalesce(v.n, 0) DESC, c."followerCount" DESC LIMIT 5`,
  ]);
  return { restaurants, reels, creators };
}

/** How many different phones reached each step in the period: where customers drop off. */
export async function funnel(from: Date) {
  const rows = await prisma.$queryRaw<{ type: string; n: number }[]>`
    SELECT type, count(DISTINCT "deviceKey")::int AS n FROM analytics_events
    WHERE "createdAt" >= ${from} AND "deviceKey" IS NOT NULL
      AND type IN ('homepage_opened', 'product_opened', 'add_to_cart', 'checkout_started', 'order_placed')
    GROUP BY type`;
  const visitors = await prisma.visitDay.findMany({ where: { createdAt: { gte: from } }, distinct: ["deviceKey"], select: { deviceKey: true } }).then((r) => r.length);
  const get = (t: string) => rows.find((r) => r.type === t)?.n ?? 0;
  return [
    { label: "Opened numnum", n: Math.max(visitors, get("homepage_opened")) },
    { label: "Opened a dish", n: get("product_opened") },
    { label: "Added to cart", n: get("add_to_cart") },
    { label: "Started checkout", n: get("checkout_started") },
    { label: "Placed an order", n: get("order_placed") },
  ];
}
