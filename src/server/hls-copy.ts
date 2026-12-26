import "server-only";
import { prisma } from "./db";
import { r2Configured, r2Exists, r2Put, r2PublicUrl } from "./r2";
import { HLS_VIDEO_IDS } from "@/lib/hls-video-ids";

// New reels get automatic quality by themselves: Cloudflare Stream already makes 240p–720p of every
// upload, and this copies those pieces into Cloudflare R2 (served from v.oviff.com, cached in
// Beirut / Marseille), then points the reel at the copy. Nothing is re-encoded: it's a plain copy,
// a few minutes after the reel is ready. If a copy fails, the reel keeps playing from Stream.

const STREAM = /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/([a-f0-9]{32})\/manifest\/video\.m3u8/;
/** Qualities copied: up to 720p (the largest a phone feed needs). */
const MAX_SHORT_SIDE = 720;
/** Reels copied per run (each is about 10–30 MB). */
const PER_RUN = 3;
/** Wait this long after a reel is ready, so Stream has finished every quality. */
const SETTLE_MS = 5 * 60_000;

export const hlsKeyUrl = (uid: string) => r2PublicUrl(`hls/${uid}/master.m3u8`);
/** The package made on the uploader's phone (lib/hls-package.ts), by media asset. */
export const phoneHlsKey = (assetId: string) => `hls/a-${assetId}/master.m3u8`;
export const phoneHlsUrl = (assetId: string) => r2PublicUrl(phoneHlsKey(assetId));
/** Any R2 copy a reel already plays (phone-made or copied from Stream). */
const HAS_COPY = /\/hls\/[A-Za-z0-9_-]+\/master\.m3u8$/;
const HAS_STATIC = new Set<string>(HLS_VIDEO_IDS);

async function get(url: string): Promise<Response> {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(url, { cache: "no-store" }).catch(() => null);
    if (res?.ok) return res;
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`fetch failed: ${url.slice(0, 120)}`);
}
const text = async (url: string) => (await get(url)).text();
const bytes = async (url: string) => {
  const b = await (await get(url)).arrayBuffer();
  return new Uint8Array(b);
};

/** Copies one playlist (a quality or the sound) and its pieces to hls/<uid>/<dir>/. */
async function copyPlaylist(uid: string, dir: string, url: string) {
  const src = await text(url);
  const out: string[] = [];
  let n = 0;
  const pieces: { key: string; from: string; type: string }[] = [];
  for (const line of src.split(/\r?\n/)) {
    const map = line.match(/^#EXT-X-MAP:URI="([^"]+)"(.*)$/);
    if (map) {
      pieces.push({ key: `hls/${uid}/${dir}/init.mp4`, from: new URL(map[1], url).href, type: "video/mp4" });
      out.push(`#EXT-X-MAP:URI="init.mp4"${map[2]}`);
    } else if (line && !line.startsWith("#")) {
      n++;
      pieces.push({ key: `hls/${uid}/${dir}/s${n}.m4s`, from: new URL(line, url).href, type: "video/iso.segment" });
      out.push(`s${n}.m4s`);
    } else out.push(line);
  }
  if (!n) throw new Error(`empty playlist ${dir}`);
  // A few at a time, so the copy never takes over the server's connection.
  for (let i = 0; i < pieces.length; i += 4) {
    await Promise.all(pieces.slice(i, i + 4).map(async (p) => r2Put(p.key, (await bytes(p.from)) as Uint8Array<ArrayBuffer>, p.type)));
  }
  await r2Put(`hls/${uid}/${dir}/index.m3u8`, new TextEncoder().encode(out.join("\n")) as Uint8Array<ArrayBuffer>, "application/vnd.apple.mpegurl");
}

/** Copies a Stream video's qualities up to 720p (and its sound) to R2. The main playlist goes last. */
export async function copyStreamToR2(streamManifestUrl: string): Promise<string> {
  const uid = streamManifestUrl.match(STREAM)?.[1];
  if (!uid) throw new Error("not a Stream video");
  const master = await text(streamManifestUrl);
  const lines = master.split(/\r?\n/);
  const out: string[] = [];
  let kept = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const media = line.match(/^(#EXT-X-MEDIA:.*URI=")([^"]+)(".*)$/);
    if (media) {
      const dir = `a${out.filter((l) => l.startsWith("#EXT-X-MEDIA")).length}`;
      await copyPlaylist(uid, dir, new URL(media[2], streamManifestUrl).href);
      out.push(`${media[1]}${dir}/index.m3u8${media[3]}`);
      continue;
    }
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const res = line.match(/RESOLUTION=(\d+)x(\d+)/);
      const short = res ? Math.min(+res[1], +res[2]) : 0;
      const next = lines[i + 1] ?? "";
      i++;
      if (!short || short > MAX_SHORT_SIDE || !next || next.startsWith("#")) continue;
      const dir = `v${short}`;
      await copyPlaylist(uid, dir, new URL(next, streamManifestUrl).href);
      out.push(line.replace(/,SCORE=[\d.]+/, ""), `${dir}/index.m3u8`);
      kept++;
      continue;
    }
    out.push(line);
  }
  if (!kept) throw new Error("no quality up to 720p");
  await r2Put(`hls/${uid}/master.m3u8`, new TextEncoder().encode(out.join("\n")) as Uint8Array<ArrayBuffer>, "application/vnd.apple.mpegurl");
  return hlsKeyUrl(uid);
}

let running = false;
const failedAt = new Map<string, number>();

/**
 * Finds published reels that play from Stream and have no R2 copy yet, copies a few, and points them
 * at the copy (reels.mp4Url = the copy's main playlist). Runs in the background every few minutes.
 */
export async function copyNewReelsToR2() {
  if (running || !r2Configured()) return;
  running = true;
  try {
    const reels = await prisma.reel.findMany({
      where: { status: "READY", visibility: "PUBLISHED", videoUrl: { contains: ".cloudflarestream.com/" }, updatedAt: { lt: new Date(Date.now() - SETTLE_MS) } },
      select: { id: true, videoUrl: true, mp4Url: true },
      orderBy: { publishedAt: "desc" },
      take: 200,
    });
    let done = 0;
    for (const r of reels) {
      if (done >= PER_RUN) break;
      const uid = r.videoUrl?.match(STREAM)?.[1];
      if (!uid || HAS_STATIC.has(uid)) continue;
      const target = hlsKeyUrl(uid);
      if (r.mp4Url && HAS_COPY.test(r.mp4Url)) continue; // already plays an R2 copy (made on the phone or copied)
      if ((failedAt.get(uid) ?? 0) > Date.now() - 60 * 60_000) continue; // retried after an hour
      try {
        if (!(await r2Exists(`hls/${uid}/master.m3u8`))) await copyStreamToR2(r.videoUrl!);
        await prisma.reel.updateMany({ where: { videoUrl: r.videoUrl }, data: { mp4Url: target } });
        console.log(`[hls] reel ${r.id} copied to R2`);
        done++;
      } catch (e) {
        failedAt.set(uid, Date.now());
        console.error(`[hls] copy failed for reel ${r.id}:`, e instanceof Error ? e.message : e);
      }
    }
  } finally {
    running = false;
  }
}
