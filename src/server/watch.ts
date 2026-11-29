import "server-only";
import { z } from "zod";
import { prisma } from "./db";
import { getSettings } from "./settings";
import { ownerKey } from "./engagement";
import { countSkip } from "./view-counters";

// How long each reel was really watched, reported by the app in small batches as people swipe on.
//  - Watched past the view minimum: the view (already saved at that moment) gets its final watch
//    time, so "how much of it do people watch" is real, not stuck at the minimum.
//  - Swiped away before that: a skip. The feed learns from it (for everyone, and for this person).

export const watchBatchSchema = z.object({
  items: z
    .array(z.object({ reelId: z.string().min(1).max(40), watchMs: z.number().finite().min(0).max(3_600_000) }))
    .max(30),
});

/** Under this, the reel never really got going on screen (still loading, or flicked straight past): not a skip. */
const MIN_SKIP_MS = 300;
export const SKIP_DAYS = 7;

export async function recordWatch(input: unknown) {
  const { items } = watchBatchSchema.parse(input);
  const viewer = await ownerKey();
  if (!viewer || !items.length) return { saved: 0 };
  const { minViewMs } = await getSettings();
  // One entry per reel (the longest), only real public reels.
  const best = new Map<string, number>();
  for (const it of items) best.set(it.reelId, Math.max(best.get(it.reelId) ?? 0, it.watchMs));
  const reels = await prisma.reel.findMany({ where: { id: { in: [...best.keys()] }, visibility: "PUBLISHED", status: "READY" }, select: { id: true, restaurantId: true } });
  const long: { id: string; ms: number }[] = [];
  const skips: { id: string; restaurantId: string }[] = [];
  for (const r of reels) {
    const ms = Math.round(best.get(r.id)!);
    if (ms >= minViewMs) long.push({ id: r.id, ms });
    else if (ms >= MIN_SKIP_MS) skips.push({ id: r.id, restaurantId: r.restaurantId });
  }
  await Promise.all([
    // The latest view of each (saved in the last half hour) gets its full watch time.
    ...long.map(
      (l) => prisma.$executeRaw`
        UPDATE reel_views SET "watchMs" = GREATEST("watchMs", ${Math.min(l.ms, 600_000)})
        WHERE id = (SELECT id FROM reel_views WHERE "reelId" = ${l.id} AND "viewerKey" = ${viewer} AND "createdAt" > now() - interval '30 minutes' ORDER BY "createdAt" DESC LIMIT 1)`,
    ),
    skips.length ? prisma.reelSkip.createMany({ data: skips.map((s) => ({ reelId: s.id, viewerKey: viewer })) }) : null,
  ]);
  for (const s of skips) countSkip(s.id, s.restaurantId);
  return { saved: long.length + skips.length };
}

/** Skips are only needed for a few days. */
export async function purgeOldSkips(now = new Date()) {
  const r = await prisma.reelSkip.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - SKIP_DAYS * 86_400_000) } } });
  return r.count;
}
