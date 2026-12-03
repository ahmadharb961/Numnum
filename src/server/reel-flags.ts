import "server-only";
import { cache } from "react";
import { prisma } from "./db";
import { likedAndSaved } from "./engagement";
import { followedRestaurantIds } from "./follows";

/** What belongs to this person: their creator profile and the restaurants they work at. */
export const viewerSelf = cache(async (userId: string | null | undefined): Promise<{ creatorId: string | null; restaurantIds: Set<string> }> => {
  if (!userId) return { creatorId: null, restaurantIds: new Set() };
  const [creator, staff] = await Promise.all([
    prisma.creator.findUnique({ where: { userId }, select: { id: true } }),
    prisma.restaurantStaff.findMany({ where: { userId }, select: { restaurantId: true } }),
  ]);
  return { creatorId: creator?.id ?? null, restaurantIds: new Set(staff.map((s) => s.restaurantId)) };
});

/** True when the reel is the viewer's own: posted as their creator profile, or by their restaurant. */
export function isOwnReel(r: { restaurant: { id: string }; creator: { id: string } | null }, self: { creatorId: string | null; restaurantIds: Set<string> }) {
  return self.restaurantIds.has(r.restaurant.id) || (!!r.creator && r.creator.id === self.creatorId);
}

/**
 * Adds what this viewer needs to see on each reel: liked, saved, following its restaurant, and
 * "mine" (their own reel: no follow button on it).
 */
export async function withViewerFlags<T extends { id: string; restaurant: { id: string }; creator: { id: string } | null }>(reels: T[], userId: string | null | undefined) {
  const [{ liked, saved }, followed, self] = await Promise.all([
    likedAndSaved(reels.map((r) => r.id)),
    followedRestaurantIds(userId, [...new Set(reels.map((r) => r.restaurant.id))]),
    viewerSelf(userId),
  ]);
  return reels.map((r) => ({ ...r, liked: liked.has(r.id), saved: saved.has(r.id), following: followed.has(r.restaurant.id), mine: isOwnReel(r, self) }));
}
