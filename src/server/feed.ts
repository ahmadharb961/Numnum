import "server-only";
import { preorderHours } from "@/lib/preorder";
import { reelBackupUrl, reelVideoUrl } from "@/lib/reel-video";
import { liveDeals } from "./deals";
import { dealForDish, dealPrice, type ShownDeal } from "@/lib/deals";
import { placeLabel } from "@/lib/utils";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getSettings } from "./settings";
import { rankReels } from "@/lib/ranking";
import { quoteDelivery, type LatLng } from "@/lib/geo";
import { isOpenAt, type OpeningHours } from "@/lib/hours";
import { LIVE_DISH } from "@/server/dish-visibility";

export const reelCardSelect = {
  id: true,
  caption: true,
  videoUrl: true,
  mp4Url: true,
  posterUrl: true,
  viewCount: true,
  likeCount: true,
  shareCount: true,
  sponsored: true,
  featured: true,
  publishedAt: true,
  restaurantId: true,
  restaurant: { select: { id: true, slug: true, displayName: true, logoUrl: true, coverUrl: true, cuisine: true, ratingAvg: true, ratingCount: true, avgPrepMinutes: true, verificationStatus: true, area: true, city: true, orderingEnabled: true, status: true, latitude: true, longitude: true, deliveryZones: true, deliveryEnabled: true, preorderEnabled: true, preorderNoticeHours: true } },
  menuItem: { select: { id: true, name: true, description: true, priceCents: true, currency: true, ratingAvg: true, ratingCount: true, available: true, archived: true, foodCategoryId: true, preorderOnly: true, soldByWeight: true, weightGrams: true } },
  paidPartnership: true,
  creator: { select: { id: true, handle: true, displayName: true, avatarUrl: true, verification: true } },
} satisfies Prisma.ReelSelect;

export type ReelCard = Prisma.ReelGetPayload<{ select: typeof reelCardSelect }>;

/** A creator's reel is public only once the restaurant accepted the tag, and while the creator is approved. */
export const creatorReelOk: Prisma.ReelWhereInput = { OR: [{ creatorId: null }, { tagStatus: "ACCEPTED", creator: { status: "APPROVED" } }] };

export const publicReelWhere: Prisma.ReelWhereInput = {
  visibility: "PUBLISHED",
  status: "READY",
  restaurant: { status: "ACTIVE" },
  menuItem: { ...LIVE_DISH },
  AND: [creatorReelOk],
};

/**
 * Ranked, paginated feed. Ranks a recent candidate window (cheap and
 * configurable), then pages through the ranked list with an offset cursor.
 */
const POOL_MS = process.env.NODE_ENV === "test" ? 0 : 30_000;
const poolSelect = { ...reelCardSelect, saveCount: true, orderInits: true, creatorId: true, durationSec: true, skipCount: true, restaurant: { select: { ...reelCardSelect.restaurant.select, openingHours: true } } } as const;
type PoolReel = Prisma.ReelGetPayload<{ select: typeof poolSelect }>;
// One pool per server process (globalThis: Next gives each bundle its own module variables).
const poolStore = globalThis as typeof globalThis & { __nnFeedPool?: { at: number; rows: Promise<PoolReel[]>; last?: PoolReel[] } | null };

/**
 * The newest 400 public reels, shared across requests for POOL_MS (read-only: never mutated).
 * Once loaded, nobody waits for it again: when it's out of date, the last copy is used while a
 * fresh one loads in the background (a visitor after a quiet spell gets an instant feed).
 */
function candidatePool(): Promise<PoolReel[]> {
  const pool = poolStore.__nnFeedPool;
  if (!pool || Date.now() - pool.at >= POOL_MS) {
    const rows = prisma.reel.findMany({ where: publicReelWhere, select: poolSelect, orderBy: { publishedAt: "desc" }, take: 400 });
    const next: NonNullable<typeof pool> = { at: Date.now(), rows, last: pool?.last };
    poolStore.__nnFeedPool = next;
    rows.then(
      (v) => (next.last = v),
      () => {
        if (poolStore.__nnFeedPool === next) poolStore.__nnFeedPool = next.last ? { at: 0, rows: Promise.resolve(next.last), last: next.last } : null; // a failed load isn't kept
      },
    );
    if (next.last && POOL_MS > 0) return Promise.resolve(next.last);
    return rows;
  }
  return pool.last && POOL_MS > 0 ? Promise.resolve(pool.last) : pool.rows;
}

// The feed's cursor carries the open's mix ("seed") with the position: seed × SEED_STEP + offset.
// The seed is the moment the app was opened (in seconds) plus a random number (0–99): a new order every
// open, and the next pages reuse it. Everything personal is read as it was at that moment, so
// watching, liking or following while scrolling doesn't move reels around (no reel skipped or
// shown twice). No change needed in the app.
const SEED_STEP = 100_000;
const SEED_EPOCH = Date.UTC(2026, 0, 1);
const SEEN_DAYS = 3;

function newSeed() {
  return Math.floor((Date.now() - SEED_EPOCH) / 1000) * 100 + Math.floor(Math.random() * 100);
}
/** When this open started (older app versions sent small random seeds: those count as now). */
function openedAt(seed: number) {
  return seed >= 1_000_000 ? new Date(SEED_EPOCH + Math.floor(seed / 100) * 1000 + 999) : new Date();
}

// How long people watch each reel, as a share of its length (views of 2 s or more). Shared by
// everyone and refreshed every QUALITY_MS.
const QUALITY_MS = process.env.NODE_ENV === "test" ? 0 : 10 * 60_000;
type Watch = { n: number; total: number };
const qualityStore = globalThis as typeof globalThis & { __nnReelQuality?: { at: number; map: Promise<Map<string, Watch>>; last?: Map<string, Watch> } | null };
function watchTimes(ids: string[]): Promise<Map<string, Watch>> {
  const q = qualityStore.__nnReelQuality;
  if (!q || Date.now() - q.at >= QUALITY_MS) {
    const map = (async () => {
      if (!ids.length) return new Map<string, Watch>();
      const rows = await prisma.$queryRaw<{ reelId: string; n: number; total: number }[]>`
        SELECT v."reelId", count(*)::int AS n, sum(LEAST(v."watchMs" / 1000.0 / r."durationSec", 1))::float AS total
        FROM reel_views v JOIN reels r ON r.id = v."reelId"
        WHERE v."reelId" = ANY(${ids}) AND r."durationSec" > 0 AND v."createdAt" > now() - interval '30 days'
        GROUP BY v."reelId"`;
      return new Map(rows.map((r) => [r.reelId, { n: r.n, total: r.total }]));
    })();
    const next: NonNullable<typeof q> = { at: Date.now(), map, last: q?.last };
    qualityStore.__nnReelQuality = next;
    map.then(
      (v) => (next.last = v),
      () => {
        if (qualityStore.__nnReelQuality === next) qualityStore.__nnReelQuality = next.last ? { at: 0, map: Promise.resolve(next.last), last: next.last } : null;
      },
    );
    // The last copy while the new one loads (same as the pool above).
    if (next.last && QUALITY_MS > 0) return Promise.resolve(next.last);
    return map.catch(() => new Map());
  }
  return q.last && QUALITY_MS > 0 ? Promise.resolve(q.last) : q.map.catch(() => new Map());
}

/**
 * Keeps the feed ready between visitors: refreshes the shared reel list and watch times, and with
 * them the database connection (called every few minutes by instrumentation.ts). Never throws.
 */
export async function warmFeed() {
  try {
    const pool = await candidatePool();
    await watchTimes(pool.map((c) => c.id));
  } catch {
    // the next visitor loads it instead
  }
}

/**
 * How much of a reel people really watch (0–1): the share watched in its views, with every quick
 * swipe-away counting as almost nothing. Smoothed (10 imaginary 40% views) so a few views don't
 * decide it.
 */
function quality(c: { viewCount: number; skipCount: number }, w: Watch | undefined): number | null {
  const views = w?.n ?? 0;
  if (!views && !c.skipCount) return null;
  const avg = views ? w!.total / views : 0.4;
  const skipRate = c.skipCount / Math.max(1, c.skipCount + c.viewCount);
  const watched = avg * (1 - skipRate) + 0.03 * skipRate;
  const n = views + c.skipCount;
  return (watched * n + 0.4 * 10) / (n + 10);
}

type Taste = { seen: Set<string>; affinity: Map<string, number>; categories: string[]; skippedReels: string[] };
// One person's taste for one open, kept for the next pages of the same open (small, bounded cache).
const tasteStore = globalThis as typeof globalThis & { __nnTaste?: Map<string, { at: number; taste: Promise<Taste> }> };
const TASTE_MS = process.env.NODE_ENV === "test" ? 0 : 10 * 60_000;
const TASTE_MAX = 5000;

/** What this viewer watched lately, and what they like (follows, orders, likes), as of `at`. */
function viewerTaste(key: string, userId: string | null | undefined, seed: number, at: Date): Promise<Taste> {
  const store = (tasteStore.__nnTaste ??= new Map());
  const id = `${key}|${seed}`;
  const hit = store.get(id);
  if (hit && Date.now() - hit.at < TASTE_MS) return hit.taste;
  const taste = (async (): Promise<Taste> => {
    const days = (n: number) => new Date(at.getTime() - n * 86_400_000);
    const [views, skips, likes, restFollows, creatorFollows, orders] = await Promise.all([
      prisma.reelView.findMany({ where: { viewerKey: key, createdAt: { gt: days(SEEN_DAYS), lte: at } }, select: { reelId: true }, distinct: ["reelId"], take: 500 }),
      prisma.reelSkip.findMany({ where: { viewerKey: key, createdAt: { gt: days(SEEN_DAYS), lte: at } }, select: { reelId: true }, orderBy: { createdAt: "desc" }, take: 500 }),
      prisma.reelLike.findMany({ where: { ownerKey: key, createdAt: { gt: days(90), lte: at } }, orderBy: { createdAt: "desc" }, take: 200, select: { reel: { select: { restaurantId: true, creatorId: true, menuItem: { select: { foodCategoryId: true } } } } } }),
      userId ? prisma.restaurantFollow.findMany({ where: { userId, createdAt: { lte: at } }, select: { restaurantId: true }, take: 500 }) : [],
      userId ? prisma.creatorFollow.findMany({ where: { userId, createdAt: { lte: at } }, select: { creatorId: true }, take: 500 }) : [],
      userId ? prisma.order.findMany({ where: { userId, createdAt: { gt: days(180), lte: at }, status: { notIn: ["REJECTED", "CANCELED"] } }, select: { restaurantId: true }, distinct: ["restaurantId"], take: 50 }) : [],
    ]);
    const affinity = new Map<string, number>();
    const add = (k: string | null | undefined, v: number) => k && affinity.set(k, Math.max(affinity.get(k) ?? 0, v));
    for (const f of restFollows) add(f.restaurantId, 1);
    for (const f of creatorFollows) add(f.creatorId, 1);
    for (const o of orders) add(o.restaurantId, 0.7);
    const cats = new Map<string, number>();
    for (const l of likes) {
      add(l.reel.restaurantId, 0.5);
      add(l.reel.creatorId, 0.5);
      const c = l.reel.menuItem.foodCategoryId;
      if (c) cats.set(c, (cats.get(c) ?? 0) + 1);
    }
    // The kinds of food they like most (a category liked at least twice).
    const categories = [...cats].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
    // Skipped reels count as seen (not put first again), and the reels they keep skipping are telling:
    // a restaurant they swiped past 3+ times lately, and never followed, ordered from or liked, drops.
    const seen = new Set([...views.map((v) => v.reelId), ...skips.map((s) => s.reelId)]);
    return { seen, affinity, categories, skippedReels: skips.map((s) => s.reelId) };
  })();
  if (store.size >= TASTE_MAX) {
    for (const [k, v] of store) if (Date.now() - v.at > TASTE_MS) store.delete(k);
    if (store.size >= TASTE_MAX) store.delete(store.keys().next().value!);
  }
  store.set(id, { at: Date.now(), taste });
  taste.catch(() => store.delete(id));
  return taste;
}

// Each open's ranked order (reel ids only, a few KB), so its next pages read the very same list
// even as views and likes change the scores meanwhile: no reel skipped, none shown twice.
const orderStore = globalThis as typeof globalThis & { __nnFeedOrder?: Map<string, { at: number; ids: string[] }> };
const ORDER_MS = 60 * 60_000;
const ORDER_MAX = 10_000;
function keepOrder(id: string, ids: string[]) {
  const store = (orderStore.__nnFeedOrder ??= new Map());
  if (store.size >= ORDER_MAX) {
    for (const [k, v] of store) if (Date.now() - v.at > ORDER_MS) store.delete(k);
    while (store.size >= ORDER_MAX) store.delete(store.keys().next().value!);
  }
  store.set(id, { at: Date.now(), ids });
}
function keptOrder(id: string) {
  const hit = orderStore.__nnFeedOrder?.get(id);
  return hit && Date.now() - hit.at <= ORDER_MS ? hit.ids : null;
}

const NO_TASTE: Taste = { seen: new Set(), affinity: new Map(), categories: [], skippedReels: [] };
async function viewerKey() {
  const { ownerKey } = await import("./engagement");
  return ownerKey().catch(() => null);
}

export async function getFeed(opts: { cursor?: number; limit?: number; location?: LatLng | null; categories?: string[]; excludeIds?: string[]; viewerId?: string | null }) {
  const settings = await getSettings();
  const limit = Math.min(opts.limit ?? 6, 12);
  const raw = Math.max(0, Math.floor(opts.cursor ?? 0));
  const seed = raw >= SEED_STEP ? Math.floor(raw / SEED_STEP) : raw === 0 ? newSeed() : 0;
  const offset = raw % SEED_STEP;
  const at = openedAt(seed);
  // The candidate pool is shared by everyone for POOL_MS (one query per 30 s instead of one per feed
  // page per user); what's personal (blocked restaurants, reels to skip, distance) is applied here.
  const [pool, blocked, key, self, ads] = await Promise.all([
    candidatePool(),
    opts.viewerId ? prisma.userBlock.findMany({ where: { userId: opts.viewerId, restaurantId: { not: null } }, select: { restaurantId: true } }) : [],
    viewerKey(),
    import("./reel-flags").then((m) => m.viewerSelf(opts.viewerId)),
    import("./ads").then((m) => m.feedAds(opts.location)).catch(() => new Map<string, string>()),
  ]);
  // Sponsored reels carry their ad id (the "Ad" label and its statistics).
  const shape = (r: ReelCard) => ({ ...toPublicReel(r, opts.location), adId: ads.get(r.id) ?? null });
  const skip = new Set(opts.excludeIds ?? []);
  const blockedIds = new Set(blocked.map((b) => b.restaurantId));
  // Never the viewer's own reels (as a creator, or from a restaurant they work at).
  const own = (c: PoolReel) => self.restaurantIds.has(c.restaurant.id) || (!!c.creatorId && c.creatorId === self.creatorId);
  const orderId = `${key ?? "-"}|${seed}|${opts.location ? `${opts.location.lat.toFixed(3)},${opts.location.lng.toFixed(3)}` : ""}|${[...skip].join(",")}`;
  // A next page of this open: the same order as its first page.
  const kept = seed && offset > 0 ? keptOrder(orderId) : null;
  if (kept) {
    const byId = new Map(pool.map((c) => [c.id, c]));
    const page = kept.slice(offset, offset + limit).flatMap((id) => {
      const c = byId.get(id);
      return c && !blockedIds.has(c.restaurant.id) && !own(c) ? [c] : []; // taken down meanwhile: left out
    });
    return {
      reels: await attachDeals(page.map(shape)),
      nextCursor: offset + limit < kept.length ? seed * SEED_STEP + offset + limit : null,
    };
  }
  const taste = key ? await viewerTaste(key, opts.viewerId, seed, at).catch(() => NO_TASTE) : NO_TASTE;
  // Reels published after this open started wait for the next open (the list doesn't shift while scrolling).
  const candidates = pool.filter((c) => !skip.has(c.id) && !blockedIds.has(c.restaurant.id) && !own(c) && (!c.publishedAt || c.publishedAt <= at));
  const watch = await watchTimes(pool.map((c) => c.id));
  // Restaurants this person keeps swiping past (3+ quick skips lately, no other interest): pushed down.
  const affinity = new Map(taste.affinity);
  if (taste.skippedReels.length) {
    const restOf = new Map(pool.map((c) => [c.id, c.restaurant.id]));
    const per = new Map<string, number>();
    for (const id of taste.skippedReels) {
      const r = restOf.get(id);
      if (r) per.set(r, (per.get(r) ?? 0) + 1);
    }
    for (const [r, n] of per) if (n >= 3 && !affinity.has(r)) affinity.set(r, -0.6);
  }
  const ranked = rankReels(
    candidates.map((c) => ({
      ...c,
      publishedAt: c.publishedAt ?? new Date(0),
      deliversToViewer: opts.location ? c.restaurant.deliveryEnabled && quoteDelivery(c.restaurant, opts.location).deliverable : null,
      foodCategoryId: c.menuItem.foodCategoryId,
      sponsored: c.sponsored,
      watchQuality: quality(c, watch.get(c.id)),
      orderableNow: c.restaurant.orderingEnabled && c.menuItem.available && isOpenAt(c.restaurant.openingHours as OpeningHours, at) !== false,
    })),
    settings.feedWeights,
    { now: at, preferredCategories: [...(opts.categories ?? []), ...taste.categories], seed: seed || undefined, seen: taste.seen, affinity },
  );
  // Sponsored reels: the 5th reel, then every 7th.
  const { placeFeedAds } = await import("./ads");
  const ordered = placeFeedAds(ranked, ads, seed);
  if (seed) keepOrder(orderId, ordered.map((r) => r.id));
  const page = ordered.slice(offset, offset + limit);
  return {
    reels: await attachDeals(page.map(shape)),
    nextCursor: offset + limit < ordered.length ? seed * SEED_STEP + offset + limit : null,
  };
}

export function toPublicReel(r: ReelCard, location?: LatLng | null) {
  const q = location ? quoteDelivery(r.restaurant, location) : null;
  return {
    id: r.id,
    caption: r.caption,
    videoUrl: reelVideoUrl(r.videoUrl, r.mp4Url), // its R2 copy when it has one (see lib/reel-video.ts)
    backupVideoUrl: reelBackupUrl(r.videoUrl, r.mp4Url),
    posterUrl: r.posterUrl?.replace("height=1280", "height=960") ?? null,
    viewCount: r.viewCount,
    likeCount: r.likeCount,
    shareCount: r.shareCount,
    sponsored: r.sponsored,
    /** Paid by (or food gifted by) the restaurant: shown as "Paid partnership". */
    paidPartnership: r.paidPartnership,
    /** The food creator who posted it (null: the restaurant's own reel). */
    creator: r.creator ? { id: r.creator.id, handle: r.creator.handle, name: r.creator.displayName, avatarUrl: r.creator.avatarUrl, verified: r.creator.verification === "APPROVED" } : null,
    restaurant: {
      id: r.restaurant.id,
      slug: r.restaurant.slug,
      name: r.restaurant.displayName,
      logoUrl: r.restaurant.logoUrl,
      coverUrl: r.restaurant.coverUrl,
      cuisine: r.restaurant.cuisine,
      ratingAvg: r.restaurant.ratingAvg,
      ratingCount: r.restaurant.ratingCount,
      avgPrepMinutes: r.restaurant.avgPrepMinutes,
      verified: r.restaurant.verificationStatus === "APPROVED",
      location: placeLabel(r.restaurant.area, r.restaurant.city),
      orderingEnabled: r.restaurant.orderingEnabled,
      distanceKm: q?.km ?? null,
      deliversToYou: q ? r.restaurant.deliveryEnabled && q.deliverable : null,
    },
    item: {
      id: r.menuItem.id,
      name: r.menuItem.name,
      description: r.menuItem.description,
      priceCents: r.menuItem.priceCents,
      currency: r.menuItem.currency,
      ratingAvg: r.menuItem.ratingAvg,
      ratingCount: r.menuItem.ratingCount,
      available: r.menuItem.available,
      /** Ordered ahead: the notice in hours ("Pre-order · Ready in 24h"), or null for an order-now dish. */
      preorderHours: preorderHours(r.menuItem, r.restaurant),
      /** The price is per kg (the customer picks the weight on the dish). */
      perKg: r.menuItem.soldByWeight && r.menuItem.weightGrams.length > 0,
    },
    /** The restaurant's deal shown on this reel, and the dish's price after it (see attachDeals). */
    deal: null as ShownDeal | null,
    dealPriceCents: null as number | null,
  };
}

export type PublicReel = ReturnType<typeof toPublicReel>;

/** Adds each reel's live deal (badge + the dish's deal price): one query for the whole page. */
export async function attachDeals<R extends PublicReel>(reels: R[]): Promise<R[]> {
  const deals = await liveDeals(reels.map((r) => r.restaurant.id), { cached: true });
  return reels.map((r) => {
    const list = deals.get(r.restaurant.id) ?? [];
    return list.length ? { ...r, deal: dealForDish(list, r.item.id), dealPriceCents: dealPrice(list, r.item.id, r.item.priceCents) } : r;
  });
}
