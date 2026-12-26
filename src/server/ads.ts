import "server-only";
import { reelBackupUrl, reelVideoUrl } from "@/lib/reel-video";
import { z } from "zod";
import { prisma } from "./db";
import { notifyAdmins, notifyRestaurant } from "./notifications";
import { audit } from "./audit";
import { distanceKm, type LatLng } from "@/lib/geo";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { AD_PLACEMENTS, MAX_AD_DAYS, PLACEMENT_INFO, adWindow, beirutToday, isYmd, quoteAd, readAdPrices, type AdPrices } from "@/lib/ads";

export class AdError extends Error {
  constructor(message: string, public field?: string) {
    super(message);
  }
}

const PRICES_KEY = "adPrices";

export async function getAdPrices(): Promise<AdPrices> {
  const row = await prisma.platformSetting.findUnique({ where: { key: PRICES_KEY } });
  return readAdPrices(row?.value);
}

export async function saveAdPrices(adminId: string, prices: AdPrices) {
  const clean = readAdPrices(prices);
  await prisma.platformSetting.upsert({ where: { key: PRICES_KEY }, create: { key: PRICES_KEY, value: clean }, update: { value: clean } });
  await audit({ actorId: adminId, action: "ads.prices", entityType: "platform_setting", entityId: PRICES_KEY, data: clean });
  return clean;
}

const bookingSchema = z.object({
  placement: z.enum(AD_PLACEMENTS),
  reelId: z.string().nullish(),
  startDay: z.string().refine(isYmd, "Pick a start date"),
  days: z.coerce.number().int().min(1, "At least 1 day").max(MAX_AD_DAYS, `At most ${MAX_AD_DAYS} days`),
  radiusKm: z.coerce.number().int().min(1).max(100).nullish(),
});
export type AdBooking = z.infer<typeof bookingSchema>;

/** Checks a booking and returns what to save. The opening ad is one restaurant per day. */
async function checkBooking(restaurantId: string, raw: unknown, ignoreId?: string) {
  const b = bookingSchema.parse(raw);
  if (b.startDay < beirutToday()) throw new AdError("The start date has passed", "startDay");
  const info = PLACEMENT_INFO[b.placement];
  let reelId: string | null = null;
  if (info.needsReel) {
    if (!b.reelId) throw new AdError("Pick the reel to show", "reelId");
    const reel = await prisma.reel.findFirst({ where: { id: b.reelId, restaurantId, visibility: "PUBLISHED", status: "READY" }, select: { id: true } });
    if (!reel) throw new AdError("Pick one of your published reels", "reelId");
    reelId = reel.id;
  }
  const { startDate, endDate } = adWindow(b.startDay, b.days);
  if (b.placement === "APP_OPEN") {
    const taken = await prisma.adCampaign.findFirst({
      where: { placement: "APP_OPEN", status: { in: ["AWAITING_PAYMENT", "APPROVED", "PAUSED"] }, startDate: { lte: endDate }, endDate: { gte: startDate }, ...(ignoreId ? { id: { not: ignoreId } } : {}) },
      select: { startDate: true, endDate: true },
    });
    if (taken) throw new AdError(`The opening ad is already booked from ${formatDate(taken.startDate)} to ${formatDate(taken.endDate)}. Pick other days.`, "startDay");
  }
  return { b, reelId, startDate, endDate };
}

/** Days the opening ad is already booked (from today), so the request form can show them. */
export async function bookedOpeningDays() {
  const rows = await prisma.adCampaign.findMany({ where: { placement: "APP_OPEN", status: { in: ["AWAITING_PAYMENT", "APPROVED", "PAUSED"] }, endDate: { gte: new Date() } }, select: { startDate: true, endDate: true }, orderBy: { startDate: "asc" }, take: 60 });
  return rows.map((r) => ({ from: r.startDate.toISOString(), to: r.endDate.toISOString() }));
}

/** A restaurant asks for an ad: saved as a request for numnum to approve. */
export async function requestAd(restaurantId: string, userId: string, raw: unknown) {
  const [{ b, reelId, startDate, endDate }, prices, r] = await Promise.all([checkBooking(restaurantId, raw), getAdPrices(), prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { displayName: true } })]);
  const q = quoteAd(prices, b.placement, b.days);
  const ad = await prisma.adCampaign.create({ data: { restaurantId, placement: b.placement, reelId, startDate, endDate, radiusKm: b.radiusKm ?? null, priceCents: q.totalCents, requestedById: userId } });
  await notifyAdmins({ type: "AD_REQUEST", title: `Ad request: ${r.displayName}`, body: `${PLACEMENT_INFO[b.placement].name} · ${b.days} day${b.days > 1 ? "s" : ""} from ${formatDate(startDate)} · ${formatMoney(q.totalCents)}`, link: "/admin/ads" });
  return ad;
}

export async function cancelAdRequest(restaurantId: string, id: string) {
  const n = await prisma.adCampaign.updateMany({ where: { id, restaurantId, status: "REQUESTED" }, data: { status: "CANCELED" } });
  return n.count > 0;
}

async function whishDetails() {
  const { getSettings, realWhish } = await import("./settings");
  const w = realWhish((await getSettings()).whish);
  return { name: w.recipientName, number: w.whishNumber };
}

/** numnum approves a request. A paid ad then waits for the restaurant's Whish payment (in advance). */
export async function approveAd(adminId: string, id: string, priceCents?: number | null) {
  const ad = await prisma.adCampaign.findUnique({ where: { id } });
  if (!ad || ad.status !== "REQUESTED") throw new AdError("This request was already handled");
  if (ad.endDate < new Date()) throw new AdError("These dates have passed");
  if (ad.placement === "APP_OPEN") {
    const taken = await prisma.adCampaign.findFirst({ where: { id: { not: id }, placement: "APP_OPEN", status: { in: ["AWAITING_PAYMENT", "APPROVED", "PAUSED"] }, startDate: { lte: ad.endDate }, endDate: { gte: ad.startDate } }, select: { id: true } });
    if (taken) throw new AdError("Another restaurant already has the opening ad on some of these days");
  }
  const price = priceCents != null && Number.isInteger(priceCents) && priceCents >= 0 ? priceCents : ad.priceCents;
  const free = price === 0;
  await prisma.adCampaign.update({ where: { id }, data: { status: free ? "APPROVED" : "AWAITING_PAYMENT", priceCents: price, approvedById: adminId, approvedAt: new Date(), paidAt: free ? new Date() : null } });
  await audit({ actorId: adminId, action: "ad.approve", entityType: "ad_campaign", entityId: id, data: { priceCents: price } });
  const w = await whishDetails();
  await notifyRestaurant(
    ad.restaurantId,
    free
      ? { type: "AD_APPROVED", title: { k: "Your ad is approved" }, body: { k: "{ad} from {from} to {to}.", v: { ad: PLACEMENT_INFO[ad.placement].name, from: formatDate(ad.startDate), to: formatDate(ad.endDate) } }, link: "/dashboard/promote" }
      : { type: "AD_PAY", title: { k: "Your ad is approved: pay to start it" }, body: { k: "Send {price} by Whish to {name} · {number}, then tap \"I've paid\" in Promote. The ad runs once we receive it.", v: { price: formatMoney(price), name: w.name, number: w.number } }, link: "/dashboard/promote" },
    undefined,
    { email: true },
  );
  forgetActive();
}

/** The restaurant says it sent the Whish payment; numnum confirms it. */
export async function submitAdPayment(restaurantId: string, id: string, ref: string) {
  const ad = await prisma.adCampaign.findFirst({ where: { id, restaurantId, status: "AWAITING_PAYMENT" }, include: { restaurant: { select: { displayName: true } } } });
  if (!ad) throw new AdError("This ad isn't waiting for a payment");
  await prisma.adCampaign.update({ where: { id }, data: { paymentSubmittedAt: new Date(), paymentRef: ref.trim().slice(0, 120) || null } });
  await notifyAdmins({ type: "AD_PAYMENT", title: `Ad payment sent: ${ad.restaurant.displayName}`, body: `${formatMoney(ad.priceCents)} by Whish${ref.trim() ? ` · ref ${ref.trim().slice(0, 60)}` : ""}. Confirm it in Ads.`, link: "/admin/ads" });
}

export async function confirmAdPayment(adminId: string, id: string) {
  const ad = await prisma.adCampaign.findUnique({ where: { id } });
  if (!ad || ad.status !== "AWAITING_PAYMENT") throw new AdError("This ad isn't waiting for a payment");
  await prisma.adCampaign.update({ where: { id }, data: { status: "APPROVED", paidAt: new Date() } });
  await audit({ actorId: adminId, action: "ad.paid", entityType: "ad_campaign", entityId: id, data: { priceCents: ad.priceCents, ref: ad.paymentRef } });
  const live = ad.startDate <= new Date();
  await notifyRestaurant(ad.restaurantId, {
    type: "AD_LIVE",
    title: { k: "Payment received" },
    body: live ? { k: "Your {ad} is live now. Follow its results in Promote.", v: { ad: PLACEMENT_INFO[ad.placement].name } } : { k: "Your {ad} starts on {from}.", v: { ad: PLACEMENT_INFO[ad.placement].name, from: formatDate(ad.startDate) } },
    link: "/dashboard/promote",
  });
  forgetActive();
}

export async function rejectAd(adminId: string, id: string, reason: string) {
  const ad = await prisma.adCampaign.findUnique({ where: { id } });
  if (!ad || ad.status !== "REQUESTED") throw new AdError("This request was already handled");
  await prisma.adCampaign.update({ where: { id }, data: { status: "REJECTED", rejectReason: reason.trim().slice(0, 300) || null } });
  await audit({ actorId: adminId, action: "ad.reject", entityType: "ad_campaign", entityId: id, data: { reason } });
  await notifyRestaurant(ad.restaurantId, { type: "AD_REJECTED", title: { k: "Your ad request wasn't approved" }, body: reason.trim() ? { k: "Reason: {reason}", v: { reason: reason.trim() } } : undefined, link: "/dashboard/promote" });
}

/** numnum books an ad for a restaurant itself (after a call, or as a gift): live right away. */
export async function adminCreateAd(adminId: string, raw: unknown) {
  const o = z.object({ restaurantId: z.string().min(1, "Pick a restaurant"), priceCents: z.coerce.number().int().min(0).nullish(), paid: z.boolean().optional() }).passthrough().parse(raw);
  const [{ b, reelId, startDate, endDate }, prices] = await Promise.all([checkBooking(o.restaurantId, raw), getAdPrices()]);
  const price = o.priceCents ?? quoteAd(prices, b.placement, b.days).totalCents;
  const runs = price === 0 || o.paid === true;
  const ad = await prisma.adCampaign.create({ data: { restaurantId: o.restaurantId, placement: b.placement, reelId, startDate, endDate, radiusKm: b.radiusKm ?? null, priceCents: price, status: runs ? "APPROVED" : "AWAITING_PAYMENT", approvedById: adminId, approvedAt: new Date(), paidAt: runs ? new Date() : null } });
  await audit({ actorId: adminId, action: "ad.create", entityType: "ad_campaign", entityId: ad.id, data: { placement: b.placement, days: b.days, priceCents: price, paid: runs } });
  const w = await whishDetails();
  await notifyRestaurant(
    o.restaurantId,
    runs
      ? { type: "AD_APPROVED", title: { k: "numnum booked an ad for you" }, body: { k: "{ad} from {from} to {to}.", v: { ad: PLACEMENT_INFO[b.placement].name, from: formatDate(startDate), to: formatDate(endDate) } }, link: "/dashboard/promote" }
      : { type: "AD_PAY", title: { k: "numnum booked an ad for you: pay to start it" }, body: { k: "Send {price} by Whish to {name} · {number}, then tap \"I've paid\" in Promote. The ad runs once we receive it.", v: { price: formatMoney(price), name: w.name, number: w.number } }, link: "/dashboard/promote" },
    undefined,
    { email: true },
  );
  forgetActive();
  return ad;
}

/** Pause / resume / stop (a refund for unused days, if any, is arranged by hand). */
export async function setAdState(adminId: string, id: string, action: "PAUSE" | "RESUME" | "STOP") {
  const ad = await prisma.adCampaign.findUnique({ where: { id } });
  if (!ad) throw new AdError("Ad not found");
  if (action === "PAUSE" && ad.status === "APPROVED") await prisma.adCampaign.update({ where: { id }, data: { status: "PAUSED" } });
  else if (action === "RESUME" && ad.status === "PAUSED") await prisma.adCampaign.update({ where: { id }, data: { status: "APPROVED" } });
  else if (action === "STOP" && ["APPROVED", "PAUSED", "AWAITING_PAYMENT"].includes(ad.status)) {
    await prisma.adCampaign.update({ where: { id }, data: { status: "CANCELED", endDate: ad.startDate > new Date() ? ad.endDate : new Date() } });
  } else throw new AdError("This ad can't do that now");
  await audit({ actorId: adminId, action: `ad.${action.toLowerCase()}`, entityType: "ad_campaign", entityId: id });
  forgetActive();
}

// ───── Serving ─────

const activeSelect = {
  id: true,
  placement: true,
  radiusKm: true,
  reelId: true,
  restaurant: { select: { id: true, slug: true, displayName: true, logoUrl: true, coverUrl: true, cuisine: true, area: true, city: true, latitude: true, longitude: true, ratingAvg: true, ratingCount: true, orderingEnabled: true } },
  reel: { select: { id: true, videoUrl: true, mp4Url: true, posterUrl: true, caption: true, visibility: true, status: true, menuItem: { select: { id: true, name: true, priceCents: true, currency: true } } } },
} as const;
type ActiveAd = Awaited<ReturnType<typeof loadActive>>[number];

function loadActive() {
  const now = new Date();
  return prisma.adCampaign.findMany({
    where: { status: "APPROVED", startDate: { lte: now }, endDate: { gte: now }, restaurant: { status: "ACTIVE", restrictPromotion: false } },
    select: activeSelect,
    orderBy: { approvedAt: "asc" },
    take: 200,
  });
}

// Shared for 30 s per server process (the feed and the app-open check are hot paths).
const store = globalThis as typeof globalThis & { __nnAds?: { at: number; rows: Promise<ActiveAd[]> } };
function active(): Promise<ActiveAd[]> {
  const s = store.__nnAds;
  if (s && Date.now() - s.at < (process.env.NODE_ENV === "test" ? 0 : 30_000)) return s.rows;
  const rows = loadActive().catch(() => [] as ActiveAd[]);
  store.__nnAds = { at: Date.now(), rows };
  return rows;
}
function forgetActive() {
  store.__nnAds = undefined;
}

function reaches(ad: ActiveAd, loc: LatLng | null | undefined) {
  if (!ad.radiusKm) return true;
  if (!loc || ad.restaurant.latitude == null || ad.restaurant.longitude == null) return false;
  return distanceKm(loc, { lat: ad.restaurant.latitude, lng: ad.restaurant.longitude }) <= ad.radiusKm;
}
const reelOk = (ad: ActiveAd) => !!ad.reel && ad.reel.visibility === "PUBLISHED" && ad.reel.status === "READY";

/** Today's opening ad for this customer, if any. */
export async function openingAd(loc: LatLng | null | undefined, blocked: Set<string> = new Set()) {
  const ads = (await active()).filter((a) => a.placement === "APP_OPEN" && reelOk(a) && reaches(a, loc) && !blocked.has(a.restaurant.id));
  const ad = ads[0];
  if (!ad) return null;
  return {
    id: ad.id,
    videoUrl: reelVideoUrl(ad.reel!.videoUrl, ad.reel!.mp4Url),
    backupVideoUrl: reelBackupUrl(ad.reel!.videoUrl, ad.reel!.mp4Url),
    posterUrl: ad.reel!.posterUrl,
    restaurant: { id: ad.restaurant.id, slug: ad.restaurant.slug, name: ad.restaurant.displayName, logoUrl: ad.restaurant.logoUrl },
    item: ad.reel!.menuItem ? { id: ad.reel!.menuItem.id, name: ad.reel!.menuItem.name, priceCents: ad.reel!.menuItem.priceCents, currency: ad.reel!.menuItem.currency } : null,
  };
}

/** Sponsored feed reels for this customer: reel id → ad id. */
export async function feedAds(loc: LatLng | null | undefined): Promise<Map<string, string>> {
  const ads = (await active()).filter((a) => a.placement === "FEED" && reelOk(a) && reaches(a, loc));
  return new Map(ads.map((a) => [a.reelId!, a.id]));
}

/** The featured restaurant on the Restaurants tab (rotates hourly when several are booked). */
export async function featuredRestaurantAd(loc: LatLng | null | undefined, blocked: Set<string> = new Set()) {
  const ads = (await active()).filter((a) => a.placement === "RESTAURANTS_TOP" && reaches(a, loc) && !blocked.has(a.restaurant.id));
  if (!ads.length) return null;
  const ad = ads[Math.floor(Date.now() / 3600_000) % ads.length];
  const r = ad.restaurant;
  return { id: ad.id, restaurant: { id: r.id, slug: r.slug, name: r.displayName, logoUrl: r.logoUrl, coverUrl: r.coverUrl, cuisine: r.cuisine, area: r.area, city: r.city, ratingAvg: r.ratingAvg, ratingCount: r.ratingCount } };
}

/** Where sponsored reels go in the feed: the 5th reel, then every 7th (5, 12, 19, …). */
export function placeFeedAds<T extends { id: string }>(ranked: T[], ads: Map<string, string>, seed = 0): T[] {
  if (!ads.size) return ranked;
  const adReels = ranked.filter((r) => ads.has(r.id));
  if (!adReels.length) return ranked;
  const rest = ranked.filter((r) => !ads.has(r.id));
  // A different first ad on each open.
  const order = adReels.map((_, i) => adReels[(i + seed) % adReels.length]);
  const out: T[] = [];
  let a = 0;
  for (const r of rest) {
    if (out.length >= 4 && (out.length - 4) % 7 === 0 && a < order.length) out.push(order[a++]);
    out.push(r);
  }
  return out;
}

// ───── Statistics ─────

export async function recordAdEvent(adId: string, kind: "view" | "complete" | "tap", deviceKey: string | null) {
  const ad = await prisma.adCampaign.findUnique({ where: { id: adId }, select: { id: true, restaurantId: true, reelId: true } });
  if (!ad) return;
  const field = kind === "view" ? "views" : kind === "complete" ? "completes" : "taps";
  await prisma.$transaction([
    prisma.adCampaign.update({ where: { id: adId }, data: { [field]: { increment: 1 } } }),
    // Kept per phone: reach (people), the day-by-day chart and the orders an ad brought.
    prisma.analyticsEvent.create({ data: { type: `ad_${kind}`, restaurantId: ad.restaurantId, reelId: ad.reelId, deviceKey, data: { adId } } }),
  ]);
}

/** Instagram-style insights for one ad: reach and a day-by-day breakdown (Beirut days). */
export async function adInsights(adId: string) {
  const [reach, days, orderDays] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT "deviceKey")::int AS n FROM analytics_events WHERE type = 'ad_view' AND data->>'adId' = ${adId}`,
    prisma.$queryRaw<{ day: string; views: number; reach: number; completes: number; taps: number }[]>`
      SELECT to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Beirut', 'YYYY-MM-DD') AS day,
        count(*) FILTER (WHERE type = 'ad_view')::int AS views,
        count(DISTINCT "deviceKey") FILTER (WHERE type = 'ad_view')::int AS reach,
        count(*) FILTER (WHERE type = 'ad_complete')::int AS completes,
        count(*) FILTER (WHERE type = 'ad_tap')::int AS taps
      FROM analytics_events WHERE type IN ('ad_view', 'ad_complete', 'ad_tap') AND data->>'adId' = ${adId}
      GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<{ day: string; orders: number; sales: number }[]>`
      SELECT day, count(*)::int AS orders, coalesce(sum("totalCents"), 0)::int AS sales FROM (
        SELECT DISTINCT o.id, o."totalCents", to_char((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Beirut', 'YYYY-MM-DD') AS day
        FROM analytics_events t
        JOIN orders o ON o."restaurantId" = t."restaurantId" AND o."deviceKey" = t."deviceKey"
          AND o."createdAt" >= t."createdAt" AND o."createdAt" <= t."createdAt" + interval '24 hours'
          AND o.status NOT IN ('REJECTED', 'CANCELED', 'FAILED')
        WHERE t.type = 'ad_tap' AND t."deviceKey" IS NOT NULL AND t.data->>'adId' = ${adId}
      ) x GROUP BY 1 ORDER BY 1`,
  ]);
  const byDay = new Map(days.map((d) => [d.day, { ...d, orders: 0, salesCents: 0 }]));
  for (const o of orderDays) {
    const d = byDay.get(o.day) ?? { day: o.day, views: 0, reach: 0, completes: 0, taps: 0, orders: 0, salesCents: 0 };
    d.orders = o.orders;
    d.salesCents = o.sales;
    byDay.set(o.day, d);
  }
  return { reach: reach[0]?.n ?? 0, days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)) };
}

/** Orders an ad brought: orders at the restaurant from a phone that tapped the ad in the 24 h before. */
export async function adOrders(adIds: string[]): Promise<Map<string, { orders: number; salesCents: number }>> {
  const out = new Map<string, { orders: number; salesCents: number }>();
  if (!adIds.length) return out;
  const rows = await prisma.$queryRaw<{ adId: string; orders: number; sales: number }[]>`
    SELECT "adId", count(*)::int AS orders, coalesce(sum("totalCents"), 0)::int AS sales FROM (
      SELECT DISTINCT t.data->>'adId' AS "adId", o.id, o."totalCents"
      FROM analytics_events t
      JOIN orders o ON o."restaurantId" = t."restaurantId" AND o."deviceKey" = t."deviceKey"
        AND o."createdAt" >= t."createdAt" AND o."createdAt" <= t."createdAt" + interval '24 hours'
        AND o.status NOT IN ('REJECTED', 'CANCELED', 'FAILED')
      WHERE t.type = 'ad_tap' AND t."deviceKey" IS NOT NULL AND t.data->>'adId' = ANY(${adIds})
    ) x GROUP BY 1`;
  for (const r of rows) out.set(r.adId, { orders: r.orders, salesCents: r.sales });
  return out;
}

// ───── Pages ─────

/** Ads with their numbers, for the restaurant's Promote page and Admin → Ads. */
export async function adRows(where: { restaurantId?: string } = {}, take = 100) {
  const ads = await prisma.adCampaign.findMany({
    where: { ...where, ...(where.restaurantId ? {} : { NOT: { status: "CANCELED", approvedAt: null } }) },
    orderBy: [{ createdAt: "desc" }],
    take,
    include: { restaurant: { select: { displayName: true } }, reel: { select: { id: true, posterUrl: true, menuItem: { select: { name: true } } } } },
  });
  const shown = ads.filter((a) => a.paidAt);
  const [orders, insights] = await Promise.all([adOrders(shown.map((a) => a.id)), Promise.all(shown.map((a) => adInsights(a.id).then((x) => [a.id, x] as const)))]);
  const ins = new Map(insights);
  return ads.map((a) => ({
    id: a.id,
    restaurant: a.restaurant.displayName,
    placement: a.placement,
    reel: a.reel ? { id: a.reel.id, posterUrl: a.reel.posterUrl, dish: a.reel.menuItem?.name ?? "" } : null,
    startDate: a.startDate.toISOString(),
    endDate: a.endDate.toISOString(),
    radiusKm: a.radiusKm,
    priceCents: a.priceCents,
    status: a.status,
    rejectReason: a.rejectReason,
    views: a.views,
    completes: a.completes,
    taps: a.taps,
    orders: orders.get(a.id)?.orders ?? 0,
    salesCents: orders.get(a.id)?.salesCents ?? 0,
    reach: ins.get(a.id)?.reach ?? 0,
    days: ins.get(a.id)?.days ?? [],
    paymentSubmittedAt: a.paymentSubmittedAt?.toISOString() ?? null,
    paymentRef: a.paymentRef,
  }));
}

/** A restaurant's published reels to pick from. */
export async function adReels(restaurantIds: string[]) {
  const reels = await prisma.reel.findMany({
    where: { restaurantId: { in: restaurantIds }, visibility: "PUBLISHED", status: "READY" },
    orderBy: { createdAt: "desc" },
    take: 40 * Math.max(1, restaurantIds.length),
    select: { id: true, restaurantId: true, posterUrl: true, menuItem: { select: { name: true } } },
  });
  return reels.map((r) => ({ restaurantId: r.restaurantId, id: r.id, posterUrl: r.posterUrl, dish: r.menuItem?.name ?? "" }));
}
