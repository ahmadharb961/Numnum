import type { Viewport } from "next";
import { firstReelBootScript, startFromFile, warmUpFirstReel } from "@/lib/reel-warmup";
import { getCurrentUser } from "@/server/auth";
import { ReelFeed } from "@/components/customer/reel-feed";
import { getFeed } from "@/server/feed";
import { withViewerFlags } from "@/server/reel-flags";
import { getSettings } from "@/server/settings";
import { customerLocation } from "@/server/location";
import { getT } from "@/i18n/server";
import { cookies } from "next/headers";
import { WARM_COOKIE } from "@/lib/warm-reels";

export const dynamic = "force-dynamic";
// Black status bar above the full-screen video feed.
export const viewport: Viewport = { themeColor: "#000000" };

export default async function HomePage() {
  // Independent lookups together (settings are cached per request, so getFeed reuses them).
  const [t, loc, me, settings] = await Promise.all([getT(), customerLocation(), getCurrentUser(), getSettings()]);
  // Reels kept on this phone for an instant start (lib/warm-reels): one of them opens the feed.
  const kept = ((await cookies()).get(WARM_COOKIE)?.value ?? "").split(".").filter((x) => /^[a-z0-9]{10,40}$/.test(x)).slice(0, 5);
  const feed = await getFeed({ cursor: 0, limit: 6, location: loc, viewerId: me?.id, preferFirst: kept });
  warmUpFirstReel(feed.reels[0]);
  const flagged = await withViewerFlags(feed.reels, me?.id);
  // The first reel is one this phone keeps: it plays from the phone (see lib/warm-reels).
  const firstKept = !!feed.reels[0] && kept.includes(feed.reels[0].id);
  return (
    <main>
      <h1 className="sr-only">{t("numnum — food reels from Lebanese restaurants")}</h1>
      {/* Starts the first reel before the app loads; the feed adopts this video. */}
      {(() => {
        const boot = firstReelBootScript(feed.reels[0], 0, { saved: firstKept });
        return <script dangerouslySetInnerHTML={{ __html: boot }} />;
      })()}
      <ReelFeed locationLabel={loc?.label ?? null} initial={startFromFile(flagged, 0, firstKept)} initialCursor={feed.nextCursor} minViewMs={settings.minViewMs} />
    </main>
  );
}
