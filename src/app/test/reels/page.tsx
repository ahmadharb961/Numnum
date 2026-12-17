import type { Metadata } from "next";
import { BackButton } from "@/components/back-button";
import { ReelPlaybackTest, type TestReel } from "@/components/reel-playback-test";
import { prisma } from "@/server/db";
import { ensureMp4Download, streamUidOf, type Mp4Status } from "@/server/stream";

export const metadata: Metadata = { title: "Reel playback test", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const TEST_REELS = 6;

// Cloudflare is asked at most once a minute, however often the page is opened.
let checked: { at: number; statuses: Map<string, { status: Mp4Status; percent: number }> } | null = null;

async function mp4Statuses(uids: string[]) {
  if (checked && Date.now() - checked.at < 60_000 && uids.every((u) => checked!.statuses.has(u))) return checked.statuses;
  const statuses = new Map<string, { status: Mp4Status; percent: number }>();
  for (let i = 0; i < uids.length; i += 6) {
    const batch = uids.slice(i, i + 6);
    const got = await Promise.all(batch.map((u) => ensureMp4Download(u).catch(() => ({ status: "error" as const, percent: 0 }))));
    batch.forEach((u, j) => statuses.set(u, got[j]));
  }
  checked = { at: Date.now(), statuses };
  return statuses;
}

/** Plays the same reels as they stream today (many small pieces) and as one MP4 file, and times both. */
export default async function ReelPlaybackTestPage() {
  const reels = await prisma.reel.findMany({
    where: { status: "READY", visibility: "PUBLISHED", videoUrl: { endsWith: "/manifest/video.m3u8" }, videoAsset: { storageKey: { startsWith: "stream:" } } },
    orderBy: { publishedAt: "desc" },
    select: { id: true, videoUrl: true, posterUrl: true, durationSec: true, menuItem: { select: { name: true } }, restaurant: { select: { displayName: true } }, videoAsset: { select: { storageKey: true } } },
    take: 40,
  });
  // Every live reel gets its single-file copy; the newest few are the ones tested.
  const statuses = await mp4Statuses(reels.map((r) => streamUidOf(r.videoAsset.storageKey)!).filter(Boolean));
  const all = reels.map((r) => ({ reel: r, mp4: statuses.get(streamUidOf(r.videoAsset.storageKey)!) ?? { status: "error" as Mp4Status, percent: 0 } }));
  const ready = all.filter((x) => x.mp4.status === "ready");
  const tested: TestReel[] = ready.slice(0, TEST_REELS).map(({ reel }) => ({
    id: reel.id,
    name: `${reel.menuItem.name} · ${reel.restaurant.displayName}`,
    hls: reel.videoUrl!,
    mp4: reel.videoUrl!.replace("/manifest/video.m3u8", "/downloads/default.mp4"),
    poster: reel.posterUrl,
  }));
  const preparing = all.filter((x) => x.mp4.status === "inprogress");
  const failed = all.filter((x) => x.mp4.status === "error" || x.mp4.status === "unavailable");

  return (
    <main className="container-app min-h-dvh bg-cream pb-16" style={{ paddingTop: "calc(1rem + var(--safe-top))" }}>
      <BackButton fallback="/account" className="mb-2 grid h-10 w-10 place-items-center rounded-full hover:bg-black/5" />
      <h1 className="text-xl font-bold">Reel playback test</h1>
      <p className="mt-1 text-sm text-black/60">
        Single-file copies ready: {ready.length} of {all.length}
        {preparing.length ? ` · ${preparing.length} still being prepared (reload in a few minutes)` : ""}
        {failed.length ? ` · ${failed.length} failed` : ""}
      </p>
      <ReelPlaybackTest reels={tested} />
    </main>
  );
}
