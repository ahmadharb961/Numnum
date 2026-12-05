import { beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Cloudflare is replaced by a fake: the job's own logic (pick, compress, upload, swap) is real.
const cf = vi.hoisted(() => ({ uploads: [] as Buffer[], ready: new Set<string>(), deleted: [] as string[], top: 3_500_000 }));
vi.mock("@/server/stream", async (orig) => ({
  ...(await orig<typeof import("@/server/stream")>()),
  streamConfigured: () => true,
  streamDownload: async () => ({ ready: true, url: "https://cf.test/original.mp4" }),
  uploadVideoToStream: async (b: Buffer) => (cf.uploads.push(b), "b".repeat(32)),
  getStreamVideo: async (uid: string) => ({ ready: cf.ready.has(uid), failed: false, error: null, durationSec: 4, hls: `https://customer-abc.cloudflarestream.com/${uid}/manifest/video.m3u8` }),
  deleteStreamVideo: async (uid: string) => void cf.deleted.push(uid),
}));

import { prisma } from "@/server/db";
import { compressStep, compressVideo, ffmpegPath, wasmFfmpegDir } from "@/server/compress";
import { makeRestaurant, resetDb } from "./helpers";

const hasFfmpeg = !!ffmpegPath();
let heavy: Buffer;
if (hasFfmpeg) {
  // A 4 s, 1080×1920, ~8 Mbps camera-like clip.
  const dir = mkdtempSync(join(tmpdir(), "nn-ct-"));
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:v", "libx264", "-b:v", "8M", "-c:a", "aac", "-shortest", join(dir, "heavy.mp4")]);
  heavy = readFileSync(join(dir, "heavy.mp4"));
}

describe.skipIf(!hasFfmpeg)("reels compressed to TikTok size", () => {
  beforeEach(async () => {
    await resetDb();
    cf.uploads = [];
    cf.ready = new Set();
    cf.deleted = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (String(url).endsWith(".m3u8")) return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=${cf.top}\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900000\nb.m3u8\n`);
      return new Response(new Uint8Array(heavy));
    });
  });

  it("compresses a camera-quality video to 720p at about 1 Mbps", async () => {
    const out = await compressVideo(heavy);
    const probe = (b: Buffer) => {
      const d = mkdtempSync(join(tmpdir(), "nn-cp-"));
      require("node:fs").writeFileSync(join(d, "v.mp4"), b);
      return execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=bit_rate", "-of", "json", join(d, "v.mp4")]).toString();
    };
    const info = JSON.parse(probe(out));
    expect(info.streams[0].width).toBe(720);
    expect(info.streams[0].height).toBe(1280);
    expect(Number(info.format.bit_rate)).toBeLessThan(1_400_000);
    expect(out.length).toBeLessThan(heavy.length / 3);
  }, 120_000);

  it("hosts with no native ffmpeg (Hostinger) compress with the WebAssembly ffmpeg, same result", async () => {
    const dir = wasmFfmpegDir();
    expect(dir).toBeTruthy();
    const out = await compressVideo(heavy, { kind: "wasm", dir: dir! });
    const d = mkdtempSync(join(tmpdir(), "nn-cw-"));
    require("node:fs").writeFileSync(join(d, "v.mp4"), out);
    const info = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name:format=bit_rate,duration", "-of", "json", join(d, "v.mp4")]).toString());
    expect(info.streams[0].codec_name).toBe("h264");
    expect(info.streams[0].width).toBe(720);
    expect(info.streams[0].height).toBe(1280);
    expect(Number(info.format.duration)).toBeGreaterThan(3.5);
    expect(Number(info.format.bit_rate)).toBeLessThan(1_400_000);
  }, 300_000);

  it("the job compresses a heavy reel, then swaps the light version in and deletes the heavy one", async () => {
    const f = await makeRestaurant();
    const oldUid = "a".repeat(32);
    const v = await prisma.mediaAsset.create({ data: { restaurantId: f.restaurant.id, kind: "VIDEO", storageKey: `stream:${oldUid}`, url: "", mimeType: "application/x-mpegURL", sizeBytes: 1 } });
    const reel = await prisma.reel.create({ data: { restaurantId: f.restaurant.id, menuItemId: f.burger.id, videoAssetId: v.id, status: "READY", visibility: "PUBLISHED", publishedAt: new Date(), videoUrl: `https://customer-abc.cloudflarestream.com/${oldUid}/manifest/video.m3u8`, posterUrl: `https://customer-abc.cloudflarestream.com/${oldUid}/thumbnails/thumbnail.jpg?time=1s&height=960`, mp4Url: "https://x/old.mp4" } });
    expect(await compressStep()).toMatch(/^compressed/);
    expect(cf.uploads).toHaveLength(1);
    expect((await prisma.reel.findUniqueOrThrow({ where: { id: reel.id } })).lightVideoUid).toBe("b".repeat(32));
    // Still processing on Cloudflare: the heavy one keeps playing.
    expect(await compressStep()).toBe("waiting for Cloudflare");
    cf.ready.add("b".repeat(32));
    expect(await compressStep()).toMatch(/^swapped/);
    const after = await prisma.reel.findUniqueOrThrow({ where: { id: reel.id }, include: { videoAsset: true } });
    expect(after.videoUrl).toBe(`https://customer-abc.cloudflarestream.com/${"b".repeat(32)}/manifest/video.m3u8`);
    expect(after.posterUrl).toContain("b".repeat(32));
    expect(after.mp4Url).toBeNull(); // re-made from the light version
    expect(after.compressedAt).not.toBeNull();
    expect(after.videoAsset.storageKey).toBe(`stream:${"b".repeat(32)}`);
    expect(cf.deleted).toEqual([oldUid]);
    expect(await compressStep()).toBe("nothing to do");
  }, 120_000);

  it("a light reel is only marked, never re-encoded", async () => {
    cf.top = 450_000;
    const f = await makeRestaurant();
    const v = await prisma.mediaAsset.create({ data: { restaurantId: f.restaurant.id, kind: "VIDEO", storageKey: `stream:${"c".repeat(32)}`, url: "", mimeType: "application/x-mpegURL", sizeBytes: 1 } });
    await prisma.reel.create({ data: { restaurantId: f.restaurant.id, menuItemId: f.burger.id, videoAssetId: v.id, status: "READY", visibility: "PUBLISHED", publishedAt: new Date(), videoUrl: `https://customer-abc.cloudflarestream.com/${"c".repeat(32)}/manifest/video.m3u8` } });
    expect(await compressStep()).toMatch(/^light/);
    expect(cf.uploads).toHaveLength(0);
    cf.top = 3_500_000;
  });
});
