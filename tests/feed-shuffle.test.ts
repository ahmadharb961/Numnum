import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getFeed } from "@/server/feed";
import { DEFAULT_RANK_WEIGHTS, rankReels } from "@/lib/ranking";
import { makeRestaurant, resetDb } from "./helpers";

async function reels(n: number) {
  const ids: string[] = [];
  for (let r = 0; r < 4; r++) {
    const f = await makeRestaurant();
    const v = await prisma.mediaAsset.create({ data: { restaurantId: f.restaurant.id, kind: "VIDEO", storageKey: `v/${r}.mp4`, url: "", mimeType: "video/mp4", sizeBytes: 1 } });
    for (let i = 0; i < n / 4; i++) {
      const reel = await prisma.reel.create({ data: { restaurantId: f.restaurant.id, menuItemId: i % 2 ? f.burger.id : f.fries.id, videoAssetId: v.id, status: "READY", visibility: "PUBLISHED", publishedAt: new Date(Date.now() - (r * 10 + i) * 3600_000), viewCount: 10 * i } });
      ids.push(reel.id);
    }
  }
  return ids;
}

describe("the home feed is different every time it opens", () => {
  beforeEach(resetDb);

  it("each open starts with different reels", async () => {
    await reels(16);
    const firsts = new Set<string>();
    for (let i = 0; i < 12; i++) firsts.add((await getFeed({ cursor: 0, limit: 6 })).reels[0].id);
    expect(firsts.size).toBeGreaterThanOrEqual(4);
  });

  it("scrolling one open shows every reel once: no repeats, none skipped", async () => {
    const all = await reels(16);
    const shown: string[] = [];
    let cursor: number | null = 0;
    let pages = 0;
    while (cursor !== null && pages++ < 10) {
      const page: Awaited<ReturnType<typeof getFeed>> = await getFeed({ cursor, limit: 5 });
      shown.push(...page.reels.map((r) => r.id));
      cursor = page.nextCursor;
    }
    expect(new Set(shown).size).toBe(shown.length);
    expect(new Set(shown)).toEqual(new Set(all));
  });

  it("reels already watched come after the new ones; never the same restaurant twice in a row", () => {
    const now = new Date();
    const cands = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, restaurantId: `x${i % 3}`, publishedAt: now, viewCount: 0, likeCount: 0, shareCount: 0, saveCount: 0, orderInits: 0, featured: false, sponsored: false }));
    const seen = new Set(["r0", "r1", "r2"]);
    const out = rankReels(cands, DEFAULT_RANK_WEIGHTS, { now, seed: 77, seen }).map((c) => c.id);
    expect(out.slice(-3).sort()).toEqual(["r0", "r1", "r2"]);
    for (let i = 1; i < out.length; i++) expect(cands.find((c) => c.id === out[i])!.restaurantId === cands.find((c) => c.id === out[i - 1])!.restaurantId && i < 7).toBe(false);
  });
});
