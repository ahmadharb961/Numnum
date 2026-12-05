import "server-only";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "./db";
import { customerCodeFromUrl, deleteStreamVideo, getStreamVideo, playbackUrls, streamConfigured, streamDownload, streamUidOf, uploadVideoToStream } from "./stream";

// Reels compressed the TikTok way: 720p at about 1 Mbps. Phone cameras upload 2.5–4.5 Mbps
// videos and Cloudflare keeps that weight in every quality it makes, so on ordinary Wi-Fi or 4G
// each swipe waited for a heavy video. Here, a background job takes each heavy reel (new uploads
// included, minutes after they go live), compresses it with ffmpeg, uploads the light version to
// Cloudflare, swaps it in once ready and deletes the heavy one. Light reels are left as they are.

/** A reel whose best quality is above this is compressed. */
const HEAVY_BPS = 1_600_000;
const FFMPEG_ARGS = (input: string, output: string) => [
  "-nostdin", "-y", "-i", input,
  "-vf", "scale='min(720,iw)':-2:flags=bicubic,fps=30",
  "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-pix_fmt", "yuv420p",
  "-crf", "26", "-maxrate", "1100k", "-bufsize", "2200k", "-g", "60",
  "-c:a", "aac", "-b:a", "96k", "-ac", "2",
  "-movflags", "+faststart", output,
];

let ffmpegBin: string | null | undefined;
/** The ffmpeg bundled with the app (optional npm package @ffmpeg-installer/linux-x64, which
 *  carries the program itself: nothing is downloaded), if it installed. */
function bundledFfmpeg(): string | null {
  try {
    const p = join(process.cwd(), "node_modules", "@ffmpeg-installer", "linux-x64", "ffmpeg");
    chmodSync(p, 0o755);
    return p;
  } catch {
    return null;
  }
}

/** The ffmpeg this server can run (FFMPEG_PATH, the system one, else the bundled one); null when none runs. */
export function ffmpegPath(): string | null {
  if (ffmpegBin !== undefined) return ffmpegBin;
  for (const bin of [process.env.FFMPEG_PATH, "ffmpeg", bundledFfmpeg()].filter(Boolean) as string[]) {
    const r = spawnSync(bin, ["-version"], { timeout: 8000 });
    if (r.status === 0) return (ffmpegBin = bin);
  }
  return (ffmpegBin = null);
}

function run(bin: string, args: string[], timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => (clearTimeout(t), reject(e)));
    p.on("close", (code) => (clearTimeout(t), code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-300)}`))));
  });
}

/** The heaviest quality Cloudflare serves for this video (bits/s), from its playlist. */
export async function topBitrate(hlsUrl: string): Promise<number> {
  const res = await fetch(hlsUrl, { cache: "no-store" });
  if (!res.ok) return 0;
  const bws = [...(await res.text()).matchAll(/[:,]BANDWIDTH=(\d+)/g)].map((m) => Number(m[1]));
  return bws.length ? Math.max(...bws) : 0;
}

/** Compresses an MP4 file (bytes in, bytes out). */
export async function compressVideo(input: Buffer, bin = ffmpegPath()): Promise<Buffer> {
  if (!bin) throw new Error("NO_FFMPEG");
  const dir = await mkdtemp(join(tmpdir(), "nn-compress-"));
  try {
    await writeFile(join(dir, "in.mp4"), input);
    await run(bin, FFMPEG_ARGS(join(dir, "in.mp4"), join(dir, "out.mp4")), 10 * 60_000);
    return await readFile(join(dir, "out.mp4"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let busy = false;

/**
 * One step of the job (called every few minutes): first finishes reels whose light version is
 * ready on Cloudflare (swaps it in), then compresses the next heavy reel, if any. One at a time, so
 * the server never gets loaded down. Never throws. Returns what it did.
 */
export async function compressStep(): Promise<string> {
  if (busy || !streamConfigured()) return "skip";
  busy = true;
  try {
    // 1) Light versions that finished processing on Cloudflare: swap them in.
    const pending = await prisma.reel.findMany({ where: { lightVideoUid: { not: null } }, select: { id: true, videoUrl: true, posterUrl: true, lightVideoUid: true, videoAssetId: true, videoAsset: { select: { storageKey: true } } }, take: 5 });
    for (const r of pending) {
      const info = await getStreamVideo(r.lightVideoUid!).catch(() => null);
      if (!info) continue;
      if (info.failed) {
        await prisma.reel.update({ where: { id: r.id }, data: { lightVideoUid: null, compressedAt: new Date() } });
        continue;
      }
      if (!info.ready) continue;
      const code = customerCodeFromUrl(info.hls) ?? customerCodeFromUrl(r.videoUrl);
      if (!code) continue;
      const urls = playbackUrls(code, r.lightVideoUid!);
      const oldUid = streamUidOf(r.videoAsset.storageKey);
      // A poster the restaurant picked stays; Cloudflare's own thumbnail moves to the new video.
      const poster = !r.posterUrl || /cloudflarestream\.com\/[a-f0-9]{32}\/thumbnails\//.test(r.posterUrl) ? urls.poster : r.posterUrl;
      await prisma.$transaction([
        prisma.reel.update({ where: { id: r.id }, data: { videoUrl: urls.hls, posterUrl: poster, mp4Url: null, lightVideoUid: null, compressedAt: new Date(), ...(info.durationSec ? { durationSec: info.durationSec } : {}) } }),
        prisma.mediaAsset.update({ where: { id: r.videoAssetId }, data: { storageKey: `stream:${r.lightVideoUid}`, url: urls.hls, posterUrl: urls.poster } }),
      ]);
      if (oldUid && oldUid !== r.lightVideoUid) await deleteStreamVideo(oldUid).catch(() => {});
      return `swapped ${r.id}`;
    }
    if (pending.length) return "waiting for Cloudflare";

    // 2) The next reel not checked yet: light ones are just marked, heavy ones compressed.
    const bin = ffmpegPath();
    const next = await prisma.reel.findFirst({
      where: { status: "READY", compressedAt: null, lightVideoUid: null, videoAsset: { storageKey: { startsWith: "stream:" } } },
      select: { id: true, videoUrl: true, videoAsset: { select: { storageKey: true } } },
      orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    });
    if (!next?.videoUrl) return "nothing to do";
    const top = await topBitrate(next.videoUrl).catch(() => 0);
    if (!top) return "playlist unavailable";
    if (top <= HEAVY_BPS) {
      await prisma.reel.update({ where: { id: next.id }, data: { compressedAt: new Date() } });
      return `light ${next.id}`;
    }
    if (!bin) return "no ffmpeg";
    const uid = streamUidOf(next.videoAsset.storageKey);
    if (!uid || uid === "pending") return "no video";
    const dl = await streamDownload(uid);
    if (!dl?.ready || !dl.url) return "waiting for the original file";
    const res = await fetch(dl.url);
    if (!res.ok) return `download failed ${res.status}`;
    const light = await compressVideo(Buffer.from(await res.arrayBuffer()), bin);
    const newUid = await uploadVideoToStream(light, `${next.id}-light.mp4`);
    await prisma.reel.update({ where: { id: next.id }, data: { lightVideoUid: newUid } });
    return `compressed ${next.id} (${Math.round(top / 1000)} kbps → ${light.length} bytes)`;
  } catch (e) {
    console.error("[compress]", (e as Error).message);
    return "error";
  } finally {
    busy = false;
  }
}
