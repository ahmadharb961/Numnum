// Simple configurable feed ranking with diversity constraint.

export type RankWeights = {
  recency: number;
  engagement: number;
  proximity: number;
  category: number;
  featured: number;
  /** How long people actually watch it (the strongest sign a reel is good). */
  quality: number;
  /** A fair first chance for new reels with few views yet. */
  explore: number;
  /** This person's own taste: restaurants/creators they follow, places they ordered from, reels they liked. */
  personal: number;
  /** Dishes they can order right now (restaurant taking orders, dish available, open now) come first. */
  orderable: number;
  halfLifeHours: number;
  maxConsecutiveSameRestaurant: number;
};

export const DEFAULT_RANK_WEIGHTS: RankWeights = {
  recency: 1,
  engagement: 1,
  proximity: 0.6,
  category: 0.5,
  featured: 1.5,
  quality: 1.2,
  explore: 0.6,
  personal: 1,
  orderable: 0.8,
  halfLifeHours: 72,
  maxConsecutiveSameRestaurant: 1,
};

export type RankCandidate = {
  id: string;
  restaurantId: string;
  publishedAt: Date;
  viewCount: number;
  likeCount: number;
  shareCount: number;
  saveCount: number;
  orderInits: number;
  featured: boolean;
  sponsored: boolean;
  /** true when the restaurant delivers to the viewer's chosen location, null when unknown */
  deliversToViewer?: boolean | null;
  foodCategoryId?: string | null;
  creatorId?: string | null;
  /** Average share of the reel people watch (0–1, smoothed), null when not known yet. */
  watchQuality?: number | null;
  /** false when it can't be ordered now (restaurant paused, dish sold out, or closed). */
  orderableNow?: boolean | null;
};

export type RankContext = {
  now?: Date;
  preferredCategories?: string[];
  /** A different number for each app open: the feed is mixed differently every time (same while scrolling). */
  seed?: number;
  /** Reels this person watched lately: they come after the ones they haven't seen. */
  seen?: Set<string>;
  /** How much this person likes each restaurant / creator (-1–1): follows, orders and likes; negative for ones they keep skipping. */
  affinity?: Map<string, number>;
};

// How each open mixes the feed: a weighted random draw down the list ranked by score. The reel in
// place i has weight e^(-i/SPREAD): the best reels are the most likely to come first, but no reel
// owns the top spot (the first reel differs from open to open), and weak reels stay near the bottom.
// With SPREAD 6, the best reel opens the feed about 1 time in 6, and the top 10 about 4 times in 5.
const SPREAD = 6;

/** A stable pseudo-random number in [0, 1) for this reel and this open. */
export function mix(seed: number, id: string): number {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export function scoreReel(c: RankCandidate, w: RankWeights, ctx: RankContext): number {
  const now = ctx.now ?? new Date();
  const ageHours = Math.max(0, (now.getTime() - c.publishedAt.getTime()) / 3.6e6);
  const recency = Math.pow(0.5, ageHours / Math.max(1, w.halfLifeHours));
  // engagement rate with Bayesian smoothing so new reels aren't punished
  const interactions = c.likeCount + 2 * c.shareCount + 2 * c.saveCount + 4 * c.orderInits;
  const engagement = (interactions + 1) / (c.viewCount + 20);
  const engagementScore = Math.min(1, engagement * 4);
  // Restaurants that can deliver to the viewer rank higher; ones that can't are pushed down.
  const proximity = c.deliversToViewer === true ? 1 : c.deliversToViewer === false ? -1 : 0;
  const category = c.foodCategoryId && ctx.preferredCategories?.includes(c.foodCategoryId) ? 1 : 0;
  const featured = c.featured || c.sponsored ? 1 : 0;
  // Watch time: 40% watched on average is neutral, more pushes it up, less pushes it down.
  const quality = c.watchQuality == null ? 0 : (c.watchQuality - 0.4) / 0.6;
  // New reels get a boost that fades as they collect their first ~200 views, so good new ones get seen.
  const explore = Math.max(0, 1 - c.viewCount / 200);
  // Liking: the stronger of the restaurant and the creator (0–1); a restaurant they keep skipping is negative.
  const ra = ctx.affinity?.get(c.restaurantId) ?? 0;
  const ca = c.creatorId ? (ctx.affinity?.get(c.creatorId) ?? 0) : 0;
  const personal = Math.max(-1, Math.min(1, ra < 0 && ca <= 0 ? ra : Math.max(ra, ca)));
  const orderable = c.orderableNow === false ? -1 : 0;
  return (
    w.recency * recency +
    w.engagement * engagementScore +
    w.proximity * proximity +
    w.category * category +
    w.featured * featured +
    (w.quality ?? 0) * quality +
    (w.explore ?? 0) * explore +
    (w.personal ?? 0) * personal +
    (w.orderable ?? 0) * orderable
  );
}

/** Re-orders a ranked list so that the same restaurant doesn't appear more than N times in a row. */
export function diversify<T extends { restaurantId: string }>(ranked: T[], maxConsecutive: number): T[] {
  const pool = [...ranked];
  const out: T[] = [];
  const left = new Map<string, number>();
  for (const r of pool) left.set(r.restaurantId, (left.get(r.restaurantId) ?? 0) + 1);
  while (pool.length) {
    const recent = out.slice(-maxConsecutive);
    const blocked = recent.length === maxConsecutive && recent.every((r) => r.restaurantId === recent[0].restaurantId) ? recent[0]?.restaurantId : null;
    // Look ahead: a restaurant with so many reels left that they can only be spread out if one goes
    // now, goes now (otherwise they'd pile up at the end, back to back).
    let must: string | null = null;
    for (const [id, c] of left) if (id !== blocked && c > maxConsecutive * (pool.length - c)) must = id;
    const idx = must ? pool.findIndex((p) => p.restaurantId === must) : blocked ? pool.findIndex((p) => p.restaurantId !== blocked) : 0;
    const next = pool.splice(idx === -1 ? 0 : idx, 1)[0];
    const c = left.get(next.restaurantId)! - 1;
    if (c) left.set(next.restaurantId, c);
    else left.delete(next.restaurantId);
    out.push(next);
  }
  return out;
}

export function rankReels<T extends RankCandidate>(cands: T[], w: RankWeights, ctx: RankContext): T[] {
  const scored = cands.map((c) => ({ c, s: scoreReel(c, w, ctx) }));
  scored.sort((a, b) => b.s - a.s || b.c.publishedAt.getTime() - a.c.publishedAt.getTime());
  const placed = scored.map((x, i) => {
    // Exponential race: smaller key comes first; a bigger weight tends to a smaller key.
    // A dish that can't be ordered right now has a quarter of the chance to come up early.
    const weight = Math.exp(-i / SPREAD) * (x.c.orderableNow === false ? 0.25 : 1);
    const k = ctx.seed ? -Math.log(Math.max(1e-9, mix(ctx.seed, x.c.id))) / weight : i;
    // Reels watched lately come after all the ones not seen yet.
    return { c: x.c, k: ctx.seen?.has(x.c.id) ? 1e12 + k : k };
  });
  placed.sort((a, b) => a.k - b.k);
  // New reels and lately watched ones are spread out on their own, so every new reel stays first.
  const max = Math.max(1, w.maxConsecutiveSameRestaurant);
  const fresh = placed.filter((x) => x.k < 1e12).map((x) => x.c);
  const watched = placed.filter((x) => x.k >= 1e12).map((x) => x.c);
  return [...diversify(fresh, max), ...diversify(watched, max)];
}
