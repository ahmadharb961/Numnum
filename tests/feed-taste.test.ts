import { beforeEach, describe, expect, it, vi } from "vitest";

// The viewer's key ("u:<id>" or "d:<device>"), normally read from the request's cookies.
const viewer = vi.hoisted(() => ({ key: null as string | null }));
vi.mock("@/server/engagement", () => ({ ownerKey: async () => viewer.key }));

import { prisma } from "@/server/db";
import { getFeed } from "@/server/feed";
import { DEFAULT_RANK_WEIGHTS, rankReels } from "@/lib/ranking";
import { makeCustomer, makeRestaurant, resetDb } from "./helpers";

async function shop(n: number) {
  const f = await makeRestaurant();
  const v = await prisma.mediaAsset.create({ data: { restaurantId: f.restaurant.id, kind: "VIDEO", storageKey: `v/${f.restaurant.id}.mp4`, url: "", mimeType: "video/mp4", sizeBytes: 1 } });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await prisma.reel.create({ data: { restaurantId: f.restaurant.id, menuItemId: i % 2 ? f.burger.id : f.fries.id, videoAssetId: v.id, status: "READY", visibility: "PUBLISHED", publishedAt: new Date(Date.now() - (i + 1) * 3600_000), viewCount: 300, durationSec: 20 } });
    ids.push(r.id);
  }
  return { ...f, ids };
}

async function allPages(firstCursor = 0, between?: (shown: string[]) => Promise<void>) {
  const shown: string[] = [];
  let cursor: number | null = firstCursor;
  for (let p = 0; cursor !== null && p < 20; p++) {
    const page: Awaited<ReturnType<typeof getFeed>> = await getFeed({ cursor, limit: 4 });
    shown.push(...page.reels.map((r) => r.id));
    cursor = page.nextCursor;
    if (between) await between(page.reels.map((r) => r.id));
  }
  return shown;
}

describe("the feed learns what each person likes", () => {
  beforeEach(async () => {
    await resetDb();
    viewer.key = null;
  });

  it("restaurants you follow come up much more often near the top", async () => {
    const shops = [await shop(4), await shop(4), await shop(4), await shop(4), await shop(4)];
    const me = await makeCustomer();
    viewer.key = `u:${me.id}`;
    await prisma.restaurantFollow.create({ data: { userId: me.id, restaurantId: shops[3].restaurant.id } });
    let fav = 0;
    for (let i = 0; i < 60; i++) {
      const top = (await getFeed({ cursor: 0, limit: 3, viewerId: me.id })).reels;
      fav += top.filter((r) => r.restaurant.id === shops[3].restaurant.id).length;
    }
    // Without taste each shop would hold ~1/5 of the top 3 (36 of 180); followed: clearly more
    // (at most 2 of the top 3, as the same restaurant never comes twice in a row).
    expect(fav).toBeGreaterThan(52); // ~76 in practice, about twice its normal share
  });

  it("reels people watch to the end rank above ones they skip through", async () => {
    const a = await shop(6);
    const b = await shop(6);
    for (const id of a.ids) for (let k = 0; k < 30; k++) await prisma.reelView.create({ data: { reelId: id, viewerKey: `d:x${k}`, watchMs: 19_000 } });
    for (const id of b.ids) for (let k = 0; k < 30; k++) await prisma.reelView.create({ data: { reelId: id, viewerKey: `d:x${k}`, watchMs: 2_500 } });
    let goodFirst = 0;
    for (let i = 0; i < 200; i++) if (a.ids.includes((await getFeed({ cursor: 0, limit: 1 })).reels[0].id)) goodFirst++;
    expect(goodFirst).toBeGreaterThanOrEqual(120); // ~73% expected; 50% if watch time didn't count
  });

  it("watching while scrolling doesn't move reels around: none skipped, none twice", async () => {
    const all = [...(await shop(5)).ids, ...(await shop(5)).ids, ...(await shop(5)).ids];
    viewer.key = "d:scroller";
    // Each page is "watched" before the next one loads (those views come after the open began).
    await new Promise((r) => setTimeout(r, 1100));
    const shown = await allPages(0, async (ids) => {
      await prisma.reelView.createMany({ data: ids.map((reelId) => ({ reelId, viewerKey: viewer.key!, watchMs: 5000, createdAt: new Date(Date.now() + 2000) })) });
    });
    expect(new Set(shown).size).toBe(shown.length);
    expect(new Set(shown)).toEqual(new Set(all));
    // The next open: everything was watched, all still there (watched ones at the end).
    expect((await allPages()).length).toBe(all.length);
  });

  it("dishes you can't order right now go after the ones you can", () => {
    const now = new Date();
    const cands = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, restaurantId: `x${i}`, publishedAt: now, viewCount: 300, likeCount: 0, shareCount: 0, saveCount: 0, orderInits: 0, featured: false, sponsored: false, orderableNow: i >= 4 }));
    let open = 0;
    for (let s = 1; s <= 200; s++) if (Number(rankReels(cands, DEFAULT_RANK_WEIGHTS, { now, seed: s })[0].id.slice(1)) >= 4) open++;
    expect(open).toBeGreaterThan(160);
  });

  it("brand-new reels get a fair first chance", () => {
    const now = new Date();
    const old = Array.from({ length: 9 }, (_, i) => ({ id: `o${i}`, restaurantId: `x${i}`, publishedAt: now, viewCount: 2000, likeCount: 40, shareCount: 0, saveCount: 0, orderInits: 0, featured: false, sponsored: false }));
    const fresh = { id: "new", restaurantId: "y", publishedAt: now, viewCount: 0, likeCount: 0, shareCount: 0, saveCount: 0, orderInits: 0, featured: false, sponsored: false };
    let top3 = 0;
    for (let s = 1; s <= 300; s++) if (rankReels([...old, fresh], DEFAULT_RANK_WEIGHTS, { now, seed: s }).slice(0, 3).some((c) => c.id === "new")) top3++;
    expect(top3).toBeGreaterThan(90); // well above its 3-in-10 share
  });
});
