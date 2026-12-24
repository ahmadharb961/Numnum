import type { Metadata } from "next";
import { BackButton } from "@/components/back-button";
import { ReelPlaybackTest, type TestReel } from "@/components/reel-playback-test";
import { prisma } from "@/server/db";

export const metadata: Metadata = { title: "Reel playback test", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const TEST_REELS = 30;
const LIGHT = new Set(["1a574057225b19b2a0626403bff035e5", "792b71dee373b074e8d191f5efb0f645", "89c55823f20c76bb78894d38509ae132", "918d01278c3c92da10679cc3650b5ce6", "d667ad0c113efec02b473859374da054", "ddf5e9b969819c70ace8fda56e246312"]);

/** Plays reels like the feed, the way the app loads them today and a lighter new way, and times both. */
export default async function ReelPlaybackTestPage() {
  const reels = await prisma.reel.findMany({
    where: { status: "READY", visibility: "PUBLISHED", videoUrl: { endsWith: "/manifest/video.m3u8" } },
    orderBy: { publishedAt: "desc" },
    select: { id: true, videoUrl: true, posterUrl: true, menuItem: { select: { name: true } }, restaurant: { select: { displayName: true } } },
    take: TEST_REELS,
  });
  // Reels with a light test copy in /public/reeltest (named by their Cloudflare video id).
  const tested: TestReel[] = reels
    .map((r) => ({ r, uid: r.videoUrl!.split("/")[3] }))
    .filter(({ uid }) => LIGHT.has(uid))
    .map(({ r, uid }) => ({ id: r.id, name: `${r.menuItem.name} · ${r.restaurant.displayName}`, hls: r.videoUrl!, mp4: `/reeltest/${uid}.mp4`, poster: r.posterUrl }));

  return (
    <main className="container-app min-h-dvh bg-cream pb-16" style={{ paddingTop: "calc(1rem + var(--safe-top))" }}>
      <BackButton fallback="/account" className="mb-2 grid h-10 w-10 place-items-center rounded-full hover:bg-black/5" />
      <h1 className="text-xl font-bold">Reel playback test</h1>
      <ReelPlaybackTest reels={tested} />
    </main>
  );
}
