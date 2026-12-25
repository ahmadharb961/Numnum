import type { Metadata } from "next";
import { BackButton } from "@/components/back-button";
import { ReelPlaybackTest, type TestReel } from "@/components/reel-playback-test";
import { prisma } from "@/server/db";
import { LIGHT_VIDEO_IDS } from "@/lib/light-video-ids";

export const metadata: Metadata = { title: "Reel playback test", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const TEST_REELS = 30;
const LIGHT = new Set<string>(LIGHT_VIDEO_IDS);
/** The R2 test set: reels with a 480p copy too (public/light/<uid>-480.mp4). */
const R2_TEST = new Set(["792b71dee373b074e8d191f5efb0f645", "918d01278c3c92da10679cc3650b5ce6", "5c5a3d2f4da4a759cf025fd3babe826b"]);

/** Plays reels like the feed, the way the app loads them today and a lighter new way, and times both. */
export default async function ReelPlaybackTestPage() {
  const R2 = (process.env.R2_PUBLIC_URL ?? "").replace(/\/+$/, "");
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
    .map(({ r, uid }) => ({
      id: r.id,
      name: `${r.menuItem.name} · ${r.restaurant.displayName}`,
      hls: r.videoUrl!,
      mp4: `/light/${uid}-v2.mp4`,
      ...(R2 && R2_TEST.has(uid) ? { r2: `${R2}/reels/${uid}-720.mp4`, r2low: `${R2}/reels/${uid}-480.mp4`, r2hls: `${R2}/hls/${uid}/master.m3u8` } : {}),
      poster: r.posterUrl,
    }))
    // With R2 set up: only the reels that have both R2 versions (the test set).
    .filter((t, _i, all) => !all.some((x) => "r2" in x) || "r2" in t);

  return (
    <main className="container-app min-h-dvh bg-cream pb-16" style={{ paddingTop: "calc(1rem + var(--safe-top))" }}>
      <BackButton fallback="/account" className="mb-2 grid h-10 w-10 place-items-center rounded-full hover:bg-black/5" />
      <h1 className="text-xl font-bold">Reel playback test</h1>
      <ReelPlaybackTest reels={tested} />
    </main>
  );
}
