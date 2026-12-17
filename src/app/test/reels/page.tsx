import type { Metadata } from "next";
import { BackButton } from "@/components/back-button";
import { ReelPlaybackTest, type TestReel } from "@/components/reel-playback-test";
import { prisma } from "@/server/db";

export const metadata: Metadata = { title: "Reel playback test", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const TEST_REELS = 6;

/** Plays reels like the feed, the way the app loads them today and a lighter new way, and times both. */
export default async function ReelPlaybackTestPage() {
  const reels = await prisma.reel.findMany({
    where: { status: "READY", visibility: "PUBLISHED", videoUrl: { endsWith: "/manifest/video.m3u8" } },
    orderBy: { publishedAt: "desc" },
    select: { id: true, videoUrl: true, posterUrl: true, menuItem: { select: { name: true } }, restaurant: { select: { displayName: true } } },
    take: TEST_REELS,
  });
  const tested: TestReel[] = reels.map((r) => ({ id: r.id, name: `${r.menuItem.name} · ${r.restaurant.displayName}`, hls: r.videoUrl!, poster: r.posterUrl }));

  return (
    <main className="container-app min-h-dvh bg-cream pb-16" style={{ paddingTop: "calc(1rem + var(--safe-top))" }}>
      <BackButton fallback="/account" className="mb-2 grid h-10 w-10 place-items-center rounded-full hover:bg-black/5" />
      <h1 className="text-xl font-bold">Reel playback test</h1>
      <ReelPlaybackTest reels={tested} />
    </main>
  );
}
