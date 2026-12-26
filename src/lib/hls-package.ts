// The automatic-quality package of a reel, made on the uploader's phone right after its light 720p:
// 720p (the light file itself, repackaged, no re-encode), 480p and 360p, in 2-second pieces (HLS).
// The same settings that played best on a 3 Mbps Lebanese Wi-Fi (Dec 25): the phone picks the
// quality by its own speed and changes it while playing. Uploaded straight to Cloudflare R2.
//
// Best effort: if anything fails here (older phone, slow encode), the reel still gets automatic
// quality from the server's copy of Cloudflare Stream's versions a few minutes later.

import { cautiousMaster } from "./hls-master";

/** The qualities: shorter side, video bitrate (0 = the light 720p as it is). */
const QUALITIES = [
  { short: 720, bps: 0 },
  { short: 480, bps: 800_000 },
  { short: 360, bps: 420_000 },
] as const;
/** Give up on the package (the reel is unaffected) past this. */
const MAX_MS = 150_000;

export type HlsFile = { path: string; type: string; data: Uint8Array<ArrayBuffer> };

/** Why the last package couldn't be made (for diagnosis). */
export let hlsPackageFailure: string | null = null;
const fail = (why: string) => {
  hlsPackageFailure = why;
  return null;
};

const TYPES: Record<string, string> = { m3u8: "application/vnd.apple.mpegurl", mp4: "video/mp4", m4s: "video/iso.segment" };
const typeOf = (p: string) => TYPES[p.split(".").pop() ?? ""] ?? "application/octet-stream";

/** Builds the 3-quality package from the light 720p MP4. Null when this phone can't. */
export async function makeHlsPackage(light: File, onProgress?: (pct: number) => void, { codec = "avc" }: { codec?: "avc" | "vp9" } = {}): Promise<HlsFile[] | null> {
  hlsPackageFailure = null;
  if (typeof window === "undefined" || typeof VideoEncoder === "undefined") return fail("no encoder");
  const t0 = performance.now();
  try {
    const mb = await import("mediabunny");
    const files: HlsFile[] = [];
    const variants: { line: string; dir: string; short: number }[] = [];
    for (let qi = 0; qi < QUALITIES.length; qi++) {
      const q = QUALITIES[qi];
      if (performance.now() - t0 > MAX_MS) return fail("too slow");
      const input = new mb.Input({ source: new mb.BlobSource(light), formats: mb.ALL_FORMATS });
      const video = await input.getPrimaryVideoTrack();
      if (!video) return fail("no video track");
      const portrait = video.displayWidth <= video.displayHeight;
      const size = portrait ? { width: q.short } : { height: q.short };
      if (q.bps && !(await mb.canEncodeVideo(codec, { width: portrait ? q.short : Math.round((q.short * video.displayWidth) / video.displayHeight), height: portrait ? Math.round((q.short * video.displayHeight) / video.displayWidth) : q.short, bitrate: q.bps }))) return fail(`no ${codec} encoder for ${q.short}p`);
      const dir = `v${q.short}`;
      const buffers = new Map<string, InstanceType<typeof mb.BufferTarget>>();
      let master = "";
      const output = new mb.Output({
        format: new mb.HlsOutputFormat({
          segmentFormat: new mb.CmafOutputFormat(),
          targetDuration: 2,
          getPlaylistPath: () => `${dir}/index.m3u8`,
          getInitPath: () => "init.mp4",
          getSegmentPath: (s) => `s${s.n}.m4s`,
          onMaster: (c) => void (master = c),
        }),
        target: new mb.PathedTarget("master.m3u8", (req) => {
          const t = new mb.BufferTarget();
          buffers.set(String(req.path), t);
          return t;
        }),
      });
      const conversion = await mb.Conversion.init({
        input,
        output,
        video: (track) => (track.id !== video.id ? { discard: true } : q.bps ? { ...size, codec, quality: new mb.Quality({ bitrate: q.bps, bitrateMode: "constant" }), frameRate: 30, keyFrameInterval: 2, forceTranscode: true } : {}),
        // The sound is already AAC in the light file: copied as it is into every quality.
        audio: (track, n) => (n > 1 ? { discard: true } : {}),
        showWarnings: false,
      });
      if (!conversion.isValid) return fail(`can't convert ${q.short}p: ${conversion.discardedTracks.map((d) => `${d.track.type} ${d.reason}`).join(", ")}`);
      conversion.onProgress = (p) => onProgress?.(Math.round(((qi + p) / QUALITIES.length) * 100));
      await conversion.execute();
      for (const [p, t] of buffers) {
        if (p === "master.m3u8" || !t.buffer) continue;
        // Pieces and init sit next to the quality's playlist.
        const path = p.startsWith(`${dir}/`) ? p : `${dir}/${p}`;
        files.push({ path, type: typeOf(path), data: new Uint8Array(t.buffer) });
      }
      // The quality's line in the main playlist (BANDWIDTH, RESOLUTION, CODECS), pointing at its folder.
      const inf = master.split(/\r?\n/).find((l) => l.startsWith("#EXT-X-STREAM-INF:"));
      if (!inf || !files.some((f) => f.path === `${dir}/index.m3u8`)) return fail(`no playlist for ${q.short}p (got ${[...buffers.keys()].join(" ")})`);
      variants.push({ line: inf, dir, short: q.short });
    }
    // 480p listed first: iPhones start with the first quality listed, then adjust.
    variants.sort((a, b) => (a.short === 480 ? -1 : b.short === 480 ? 1 : a.short - b.short));
    const master = cautiousMaster(["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-INDEPENDENT-SEGMENTS", ...variants.flatMap((v) => [v.line, `${v.dir}/index.m3u8`])].join("\n") + "\n");
    files.push({ path: "master.m3u8", type: TYPES.m3u8, data: new TextEncoder().encode(master) as Uint8Array<ArrayBuffer> });
    return files;
  } catch (e) {
    return fail(`error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
  }
}

/**
 * Sends the package straight to Cloudflare R2 with one-time upload links from numnum, then tells
 * numnum it's there (reels made from this video play it). True when the reel will use it.
 */
export async function sendHlsPackage(files: HlsFile[], assetId: string, scope?: "creator"): Promise<boolean> {
  try {
    const q = new URLSearchParams({ assetId, ...(scope ? { scope } : {}) });
    const res = await fetch(`/api/reels/hls?${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: files.map((f) => f.path) }) });
    if (!res.ok) return false;
    const { urls } = (await res.json()) as { urls: Record<string, string> };
    // Pieces first, the main playlist last: it's only there once everything it names is.
    const ordered = [...files.filter((f) => f.path !== "master.m3u8"), ...files.filter((f) => f.path === "master.m3u8")];
    const put = async (f: HlsFile) => {
      for (let i = 0; i < 3; i++) {
        const r = await fetch(urls[f.path], { method: "PUT", headers: { "content-type": f.type }, body: f.data }).catch(() => null);
        if (r?.ok) return;
        await new Promise((ok) => setTimeout(ok, 1000 * (i + 1)));
      }
      throw new Error(`upload failed: ${f.path}`);
    };
    const pieces = ordered.slice(0, -1);
    for (let i = 0; i < pieces.length; i += 4) await Promise.all(pieces.slice(i, i + 4).map(put));
    await put(ordered[ordered.length - 1]);
    const done = await fetch(`/api/reels/hls?${q}&done=1`, { method: "POST" });
    return done.ok;
  } catch {
    return false;
  }
}
