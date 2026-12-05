import "server-only";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { setPriority, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { prisma } from "./db";
import { customerCodeFromUrl, deleteStreamVideo, getStreamVideo, playbackUrls, streamConfigured, streamDownload, streamUidOf, uploadVideoToStream } from "./stream";

// Reels compressed the TikTok way: 720p at about 1 Mbps. Phone cameras upload 2.5–4.5 Mbps
// videos and Cloudflare keeps that weight in every quality it makes, so on ordinary Wi-Fi or 4G
// each swipe waited for a heavy video. Here, a background job takes each heavy reel (new uploads
// included, minutes after they go live), compresses it with ffmpeg, uploads the light version to
// Cloudflare, swaps it in once ready and deletes the heavy one. Light reels are left as they are.

/** A reel whose best quality is above this is compressed. */
const HEAVY_BPS = 1_600_000;
/** How long a swapped-out original stays on Cloudflare (links to it in feeds already sent keep working). */
const OLD_KEEP_MS = 24 * 60 * 60_000;
const FFMPEG_ARGS = (input: string, output: string) => [
  "-nostdin", "-y", "-i", input,
  "-vf", "scale='min(720,iw)':-2:flags=bicubic,fps=30",
  "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "main", "-pix_fmt", "yuv420p",
  "-crf", "26", "-maxrate", "1100k", "-bufsize", "2200k", "-g", "60",
  "-c:a", "aac", "-b:a", "96k", "-ac", "2",
  "-movflags", "+faststart", output,
];

// Hosts that install no native ffmpeg (Hostinger) use ffmpeg built for WebAssembly
// (@ffmpeg/core-st): plain JavaScript, so nothing native is installed or run. It runs in its own
// Node process, so the web server is never slowed down while a reel is compressed.
const WASM_RUNNER = `
const fs = require("fs"), path = require("path");
const [dir, input, output, ...args] = process.argv.slice(1);
require(path.join(dir, "ffmpeg-core.js"))({ wasmBinary: fs.readFileSync(path.join(dir, "ffmpeg-core.wasm")), print() {}, printErr(m) { process.stderr.write(m + "\\n"); } }).then((core) => {
  core.FS.writeFile("in.mp4", fs.readFileSync(input));
  const argv = ["ffmpeg", ...args.map((a) => (a === "@IN" ? "in.mp4" : a === "@OUT" ? "out.mp4" : a))];
  const ptrs = argv.map((a) => { const n = core.lengthBytesUTF8(a) + 1; const p = core._malloc(n); core.stringToUTF8(a, p, n); return p; });
  const list = core._malloc(ptrs.length * 4);
  ptrs.forEach((p, i) => core.setValue(list + i * 4, p, "i32"));
  try { core._main(ptrs.length, list); } catch {}
  fs.writeFileSync(output, core.FS.readFile("out.mp4"));
  process.exit(0);
}).catch((e) => { process.stderr.write(String(e)); process.exit(1); });
`;

/** Where the WebAssembly ffmpeg may be: the app folder, or next to the running server. */
export function wasmFfmpegCandidates(): string[] {
  const rel = ["node_modules", "@ffmpeg", "core-st", "dist"];
  const roots = [process.cwd(), process.env.APP_ROOT, process.argv[1] ? dirname(process.argv[1]) : undefined, process.argv[1] ? join(dirname(process.argv[1]), "..", "..") : undefined];
  return [...new Set(roots.filter(Boolean).map((r) => join(r as string, ...rel)))];
}

/** The folder of the WebAssembly ffmpeg, if installed. */
export function wasmFfmpegDir(): string | null {
  return wasmFfmpegCandidates().find((d) => existsSync(join(d, "ffmpeg-core.wasm"))) ?? null;
}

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
    // Lowest CPU priority: customers' requests always come first while a reel is compressed.
    try {
      if (p.pid) setPriority(p.pid, 19);
    } catch {
      // not allowed on this host: it still runs, at normal priority
    }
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

/** How this server compresses: a native ffmpeg, else the WebAssembly one, else not at all. */
export function compressor(): { kind: "native"; bin: string } | { kind: "wasm"; dir: string } | null {
  const bin = ffmpegPath();
  if (bin) return { kind: "native", bin };
  const dir = wasmFfmpegDir();
  return dir ? { kind: "wasm", dir } : null;
}

/** Compresses an MP4 file (bytes in, bytes out). */
export async function compressVideo(input: Buffer, how = compressor()): Promise<Buffer> {
  if (!how) throw new Error("NO_FFMPEG");
  const dir = await mkdtemp(join(tmpdir(), "nn-compress-"));
  try {
    const inFile = join(dir, "in.mp4");
    const outFile = join(dir, "out.mp4");
    await writeFile(inFile, input);
    if (how.kind === "native") await run(how.bin, FFMPEG_ARGS(inFile, outFile), 10 * 60_000);
    else await run(process.execPath, ["--max-old-space-size=512", "-e", WASM_RUNNER, how.dir, inFile, outFile, ...FFMPEG_ARGS("@IN", "@OUT")], 20 * 60_000);
    return await readFile(join(dir, "out.mp4"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let busy = false;

/** Counts an attempt that didn't finish: waiting for Cloudflare costs 1, a failure 10. At 30 the reel
 *  is left as it is (still plays, just not lighter): about 30 min of waiting or 3 failures. */
async function tried(r: { id: string; compressTries: number }, cost: number) {
  const tries = r.compressTries + cost;
  await prisma.reel.update({ where: { id: r.id }, data: { compressTries: tries, ...(tries >= 30 ? { compressedAt: new Date() } : {}) } });
  if (tries >= 30) console.error("[compress] gave up on reel", r.id);
}

/**
 * One step of the job (called every few minutes): first finishes reels whose light version is
 * ready on Cloudflare (swaps it in), then compresses the next heavy reel, if any. One at a time, so
 * the server never gets loaded down. Never throws. Returns what it did.
 */
export async function compressStep(): Promise<string> {
  if (busy || !streamConfigured()) return "skip";
  busy = true;
  let current: { id: string; compressTries: number } | null = null;
  try {
    // 0) Heavy originals swapped out over a day ago: delete them from Cloudflare.
    const old = await prisma.reel.findMany({ where: { oldVideoUid: { not: null }, compressedAt: { lt: new Date(Date.now() - OLD_KEEP_MS) } }, select: { id: true, oldVideoUid: true }, take: 5 });
    for (const r of old) {
      await deleteStreamVideo(r.oldVideoUid!).catch(() => {});
      await prisma.reel.update({ where: { id: r.id }, data: { oldVideoUid: null } });
    }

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
        // The heavy one is deleted a day later (step 0), not now: feeds already on phones and in
        // caches still point at it for a while, and those reels must keep playing.
        prisma.reel.update({ where: { id: r.id }, data: { videoUrl: urls.hls, posterUrl: poster, mp4Url: null, lightVideoUid: null, oldVideoUid: oldUid && oldUid !== r.lightVideoUid ? oldUid : null, compressedAt: new Date(), ...(info.durationSec ? { durationSec: info.durationSec } : {}) } }),
        prisma.mediaAsset.update({ where: { id: r.videoAssetId }, data: { storageKey: `stream:${r.lightVideoUid}`, url: urls.hls, posterUrl: urls.poster } }),
      ]);
      return `swapped ${r.id}`;
    }
    if (pending.length) return "waiting for Cloudflare";

    // 2) The next reel not checked yet: light ones are just marked, heavy ones compressed.
    const how = compressor();
    // Reels tried fewer times first, so one that's waiting or failing never holds up the rest.
    const next = await prisma.reel.findFirst({
      where: { status: "READY", compressedAt: null, lightVideoUid: null, videoAsset: { storageKey: { startsWith: "stream:" } } },
      select: { id: true, videoUrl: true, compressTries: true, videoAsset: { select: { storageKey: true } } },
      orderBy: [{ compressTries: "asc" }, { publishedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    });
    if (!next?.videoUrl) return "nothing to do";
    current = next;
    const top = await topBitrate(next.videoUrl).catch(() => 0);
    if (!top) return "playlist unavailable";
    if (top <= HEAVY_BPS) {
      await prisma.reel.update({ where: { id: next.id }, data: { compressedAt: new Date() } });
      return `light ${next.id}`;
    }
    if (!how) return "no ffmpeg";
    const uid = streamUidOf(next.videoAsset.storageKey);
    if (!uid || uid === "pending") return "no video";
    const dl = await streamDownload(uid);
    if (!dl?.ready || !dl.url) return (await tried(next, 1), "waiting for the original file");
    const res = await fetch(dl.url);
    if (!res.ok) return (await tried(next, 10), `download failed ${res.status}`);
    const light = await compressVideo(Buffer.from(await res.arrayBuffer()), how);
    const newUid = await uploadVideoToStream(light, `${next.id}-light.mp4`);
    await prisma.reel.update({ where: { id: next.id }, data: { lightVideoUid: newUid } });
    return `compressed ${next.id} (${Math.round(top / 1000)} kbps → ${light.length} bytes)`;
  } catch (e) {
    console.error("[compress]", (e as Error).message);
    if (current) await tried(current, 10).catch(() => {});
    return "error";
  } finally {
    busy = false;
  }
}
