import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { beirutToday } from "@/lib/ads";

/** A device is "live" if it pinged within this window (pages ping every 30 s while open). */
export const LIVE_WINDOW_MS = 90_000;

export type Platform = "web" | "ios" | "android";

/** Called every ~30 s by open customer pages: who is on numnum right now, and today's unique visitors. */
export async function recordPresence(deviceKey: string, userId: string | null, platform: Platform, path: string) {
  const rows = await prisma.$queryRaw<{ firstSeenAt: Date }[]>`
    INSERT INTO visitors ("deviceKey", "userId", platform, path, "firstSeenAt", "lastSeenAt")
    VALUES (${deviceKey}, ${userId}, ${platform}, ${path}, now(), now())
    ON CONFLICT ("deviceKey") DO UPDATE SET "lastSeenAt" = now(), path = EXCLUDED.path, platform = EXCLUDED.platform,
      "userId" = coalesce(EXCLUDED."userId", visitors."userId")
    RETURNING "firstSeenAt"`;
  const today = beirutToday();
  const isNew = !!rows[0] && beirutToday(rows[0].firstSeenAt) === today;
  await prisma.$executeRaw`INSERT INTO visit_days (day, "deviceKey", "isNew") VALUES (${today}, ${deviceKey}, ${isNew}) ON CONFLICT DO NOTHING`;
}

/** Plain-language name of a customer page, for "what people are looking at right now". */
export function pageLabel(path: string): string {
  const p = path.split("?")[0];
  if (p === "/" || p === "") return "Home feed";
  const [, a, b] = p.split("/");
  const names: Record<string, string> = {
    explore: "Explore", restaurants: "Restaurants tab", cart: "Cart", checkout: "Checkout", offers: "NumOffers", saved: "Saved",
    account: "Account", orders: "My orders", order: "Tracking an order", r: "A restaurant page", item: "A dish page", c: "A creator page",
    creator: "Creator studio", login: "Log in", register: "Sign up", search: "Search", notifications: "Notifications", following: "Following",
  };
  if (a === "r" && b) return `Restaurant: ${b.replace(/-/g, " ")}`;
  if (a === "c" && b) return `Creator: @${b}`;
  return names[a] ?? `/${a}`;
}

export async function liveStats(now = new Date()) {
  const since = new Date(now.getTime() - LIVE_WINDOW_MS);
  const today = beirutToday(now);
  const [live, pages, todayVisitors, todayNew] = await Promise.all([
    prisma.visitor.groupBy({ by: ["platform"], where: { lastSeenAt: { gte: since } }, _count: true }),
    prisma.visitor.findMany({ where: { lastSeenAt: { gte: since } }, select: { path: true, userId: true } }),
    prisma.visitDay.count({ where: { day: today } }),
    prisma.visitDay.count({ where: { day: today, isNew: true } }),
  ]);
  const by = (p: string) => live.find((x) => x.platform === p)?._count ?? 0;
  const counts = new Map<string, number>();
  for (const v of pages) counts.set(pageLabel(v.path), (counts.get(pageLabel(v.path)) ?? 0) + 1);
  return {
    now: pages.length,
    web: by("web"),
    ios: by("ios"),
    android: by("android"),
    loggedIn: pages.filter((p) => p.userId).length,
    topPages: [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 6).map(([label, n]) => ({ label, n })),
    todayVisitors,
    todayNew,
  };
}

/** Unique visitors per Beirut day (and how many were first-time), from `first` to today. */
export async function visitorsByDay(first: string) {
  return prisma.$queryRaw<{ day: string; n: number; fresh: number }[]>(Prisma.sql`
    SELECT day, count(*)::int AS n, count(*) FILTER (WHERE "isNew")::int AS fresh FROM visit_days WHERE day >= ${first} GROUP BY day`);
}
