import { beforeEach, describe, expect, it, vi } from "vitest";

// Outside a request there are no cookies: no likes/saves to look up, no viewer key.
vi.mock("@/server/engagement", async (orig) => ({
  ...(await orig<typeof import("@/server/engagement")>()),
  ownerKey: async () => null,
  likedAndSaved: async () => ({ liked: new Set<string>(), saved: new Set<string>() }),
}));
import { prisma } from "@/server/db";
import { getFeed } from "@/server/feed";
import { followingFeed, setFollow } from "@/server/follows";
import { setCreatorFollow } from "@/server/creators";
import { withViewerFlags } from "@/server/reel-flags";
import { makeCustomer, makeRestaurant, resetDb } from "./helpers";

// Nobody sees their own reels in their feeds, and nobody can follow themselves.
async function world() {
  const shop = await makeRestaurant();
  const other = await makeRestaurant();
  const creatorUser = await makeCustomer();
  const creator = await prisma.creator.create({ data: { userId: creatorUser.id, handle: "me.eats", displayName: "Me", status: "APPROVED", searchName: "me", searchText: "me" } });
  const video = await prisma.mediaAsset.create({ data: { restaurantId: null, kind: "VIDEO", storageKey: "video/own.mp4", url: "", mimeType: "video/mp4", sizeBytes: 1 } });
  const reel = (restaurantId: string, menuItemId: string, creatorId: string | null = null) =>
    prisma.reel.create({ data: { restaurantId, menuItemId, videoAssetId: video.id, creatorId, tagStatus: creatorId ? "ACCEPTED" : undefined, status: "READY", visibility: "PUBLISHED", publishedAt: new Date(Date.now() - 3600_000) } });
  const shopReel = await reel(shop.restaurant.id, shop.burger.id);
  const otherReel = await reel(other.restaurant.id, other.burger.id);
  const creatorReel = await reel(other.restaurant.id, other.fries.id, creator.id);
  return { shop, other, creatorUser, creator, shopReel, otherReel, creatorReel };
}
const ids = (feed: { reels: { id: string }[] }) => feed.reels.map((r) => r.id);

describe("your own reels and following yourself", () => {
  beforeEach(resetDb);

  it("a creator never sees their own reels in For you or Following", async () => {
    const w = await world();
    for (let i = 0; i < 5; i++) {
      const mine = ids(await getFeed({ cursor: 0, limit: 12, viewerId: w.creatorUser.id }));
      expect(mine).not.toContain(w.creatorReel.id);
      expect(mine).toEqual(expect.arrayContaining([w.shopReel.id, w.otherReel.id]));
    }
    // Everyone else still sees it.
    const someone = await makeCustomer();
    expect(ids(await getFeed({ cursor: 0, limit: 12, viewerId: someone.id }))).toContain(w.creatorReel.id);
    // Following the restaurant the creator tagged doesn't bring their own reel back.
    await setFollow(w.creatorUser.id, w.other.restaurant.id, true);
    expect(ids(await followingFeed(w.creatorUser.id))).toEqual([w.otherReel.id]);
  });

  it("a restaurant owner never sees their restaurant's reels in their feeds", async () => {
    const w = await world();
    const mine = ids(await getFeed({ cursor: 0, limit: 12, viewerId: w.shop.user.id }));
    expect(mine).not.toContain(w.shopReel.id);
    expect(mine).toContain(w.otherReel.id);
  });

  it("nobody can follow their own restaurant or their own creator profile", async () => {
    const w = await world();
    await expect(setFollow(w.shop.user.id, w.shop.restaurant.id, true)).rejects.toThrow("You can't follow your own restaurant");
    await expect(setCreatorFollow(w.creatorUser.id, w.creator.id, true)).rejects.toThrow("You can't follow yourself");
    expect(await prisma.restaurantFollow.count()).toBe(0);
    expect((await prisma.restaurant.findUniqueOrThrow({ where: { id: w.shop.restaurant.id } })).followerCount).toBe(0);
    // Following someone else still works.
    expect((await setFollow(w.shop.user.id, w.other.restaurant.id, true)).following).toBe(true);
  });

  it("reels are marked as yours (no follow button) wherever they show", async () => {
    const w = await world();
    const pub = await prisma.reel.findMany({ select: { id: true, restaurant: { select: { id: true } }, creator: { select: { id: true } } } });
    const forCreator = await withViewerFlags(pub, w.creatorUser.id);
    expect(forCreator.filter((r) => r.mine).map((r) => r.id)).toEqual([w.creatorReel.id]);
    const forOwner = await withViewerFlags(pub, w.shop.user.id);
    expect(forOwner.filter((r) => r.mine).map((r) => r.id)).toEqual([w.shopReel.id]);
    const forGuest = await withViewerFlags(pub, null);
    expect(forGuest.some((r) => r.mine)).toBe(false);
  });
});
