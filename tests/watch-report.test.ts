import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ key: "d:phone1" as string | null }));
vi.mock("@/server/engagement", async (orig) => ({ ...(await orig<typeof import("@/server/engagement")>()), ownerKey: async () => viewer.key }));

import { prisma } from "@/server/db";
import { purgeOldSkips, recordWatch } from "@/server/watch";
import { flushViewCounters } from "@/server/view-counters";
import { getFeed } from "@/server/feed";
import { makeRestaurant, resetDb } from "./helpers";

async function shop(n: number) {
  const f = await makeRestaurant();
  const v = await prisma.mediaAsset.create({ data: { restaurantId: f.restaurant.id, kind: "VIDEO", storageKey: `v/${f.restaurant.id}.mp4`, url: "", mimeType: "video/mp4", sizeBytes: 1 } });
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await prisma.reel.create({ data: { restaurantId: f.restaurant.id, menuItemId: f.burger.id, videoAssetId: v.id, status: "READY", visibility: "PUBLISHED", publishedAt: new Date(Date.now() - (i + 1) * 3600_000), viewCount: 300, durationSec: 20 } })).id);
  return { ...f, ids };
}

describe("real watch time and quick swipes", () => {
  beforeEach(async () => {
    await resetDb();
    viewer.key = "d:phone1";
  });

  it("a view gets its full watch time; a quick swipe is a skip; junk is ignored", async () => {
    const s = await shop(3);
    await prisma.reelView.create({ data: { reelId: s.ids[0], viewerKey: "d:phone1", watchMs: 2000 } });
    const r = await recordWatch({ items: [
      { reelId: s.ids[0], watchMs: 17_500 },
      { reelId: s.ids[1], watchMs: 900 },
      { reelId: s.ids[2], watchMs: 100 }, // never got going on screen: not a skip
      { reelId: "nope", watchMs: 900 },
    ] });
    expect(r.saved).toBe(2);
    expect((await prisma.reelView.findFirstOrThrow({ where: { reelId: s.ids[0] } })).watchMs).toBe(17_500);
    expect(await prisma.reelSkip.count()).toBe(1);
    await flushViewCounters();
    expect((await prisma.reel.findUniqueOrThrow({ where: { id: s.ids[1] } })).skipCount).toBe(1);
    expect((await prisma.reel.findUniqueOrThrow({ where: { id: s.ids[1] } })).viewCount).toBe(300); // views untouched
    // Someone else's view isn't changed; bad input is refused.
    viewer.key = "d:phone2";
    await recordWatch({ items: [{ reelId: s.ids[0], watchMs: 60_000 }] });
    expect((await prisma.reelView.findFirstOrThrow({ where: { reelId: s.ids[0] } })).watchMs).toBe(17_500);
    await expect(recordWatch({ items: [{ reelId: s.ids[0], watchMs: -5 }] })).rejects.toThrow();
    await expect(recordWatch({ items: Array.from({ length: 31 }, () => ({ reelId: s.ids[0], watchMs: 1 })) })).rejects.toThrow();
  });

  it("skips are kept a week", async () => {
    const s = await shop(1);
    await prisma.reelSkip.createMany({ data: [{ reelId: s.ids[0], viewerKey: "d:a", createdAt: new Date(Date.now() - 8 * 86_400_000) }, { reelId: s.ids[0], viewerKey: "d:a" }] });
    expect(await purgeOldSkips()).toBe(1);
    expect(await prisma.reelSkip.count()).toBe(1);
  });

  it("reels you swiped past go to the back; a restaurant you keep skipping drops", async () => {
    const a = await shop(4);
    const b = await shop(4);
    const c = await shop(4);
    await recordWatch({ items: [...a.ids.slice(0, 3), b.ids[0]].map((reelId) => ({ reelId, watchMs: 800 })) });
    await new Promise((r) => setTimeout(r, 1100)); // the next open starts after those skips
    let posA = 0;
    let posB = 0;
    const N = 300; // ~5.0 vs ~3.1 in practice (enough opens that chance can't close the gap)
    for (let i = 0; i < N; i++) {
      const feed = (await getFeed({ cursor: 0, limit: 12 })).reels.map((r) => r.id);
      // Skipped reels are the last ones.
      expect(new Set(feed.slice(-4))).toEqual(new Set([...a.ids.slice(0, 3), b.ids[0]]));
      posA += feed.indexOf(a.ids[3]) / N;
      posB += b.ids.slice(1).reduce((n, id) => n + feed.indexOf(id), 0) / 3 / N;
    }
    // The skipped-past restaurant's other reel now comes clearly later than a normal restaurant's.
    expect(posA).toBeGreaterThan(posB + 1);
    expect(c.ids.length).toBe(4);
  });
});
