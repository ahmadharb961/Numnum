// Reels compressed on the uploader's phone before they leave it, as TikTok and Instagram do: 720p at
// up to 3 Mbps, H.264 High (camera videos are 8–15 Mbps, often 1080p or 4K). Every phone does its own reel in a
// few seconds with its built-in video encoder (WebCodecs), so it scales with the number of uploaders,
// costs nothing on the server, and the upload itself is 3–10× smaller (faster on 4G).
//
// Safe by design: whenever anything is missing or goes wrong (older phone, unusual file, too slow),
// the original file is uploaded exactly as before.

/** The shorter side of the compressed reel (portrait reels: 720 × 1280). */
const SHORT_SIDE = 720;
/** Video bitrate aimed at: the light format numnum plays (TikTok-size reels; about half of
 *  Cloudflare Stream's 720p for the same picture). The light file is also kept on numnum and played
 *  directly (see /api/reels/light). */
export const VIDEO_BPS = 2_000_000;
const AUDIO_BPS = 96_000;
/** Give up (upload the original) if compressing takes longer than this. */
const MAX_MS = 120_000;

export type CompressResult = { file: File; compressed: boolean; reason: string; ms: number; before: number; after: number };
export type CompressOptions = {
  videoBps?: number;
  /** Ask for H.264 "High" profile (sharper at the same size). Safari's encoder can freeze with it: then
   *  the video is redone with the default profile. */
  high?: boolean;
};

/** H.264 High profile, level 4.0 (up to 1080p at 30 fps). */
const HIGH_PROFILE = "avc1.640028";
/** An encode that makes no progress for this long has frozen. */
const STALL_MS = 8_000;

/**
 * While the returned function hasn't been called, every H.264 encoder that asks for the Baseline
 * profile gets High instead. The video library picks Baseline on Safari and has no setting for it.
 */
function preferHighProfile() {
  const proto = VideoEncoder.prototype;
  const configure = proto.configure;
  proto.configure = function (config: VideoEncoderConfig) {
    return configure.call(this, /^avc1\.42/.test(config.codec) ? { ...config, codec: HIGH_PROFILE } : config);
  };
  return () => {
    proto.configure = configure;
  };
}

export async function compressForUpload(file: File, onProgress?: (pct: number) => void, { videoBps = VIDEO_BPS, high = true }: CompressOptions = {}): Promise<CompressResult> {
  const t0 = performance.now();
  const keep = (reason: string): CompressResult => ({ file, compressed: false, reason, ms: Math.round(performance.now() - t0), before: file.size, after: file.size });
  if (typeof window === "undefined" || typeof VideoEncoder === "undefined" || typeof VideoDecoder === "undefined") return keep("no encoder");
  try {
    const mb = await import("mediabunny");
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const video = await input.getPrimaryVideoTrack();
    if (!video) return keep("no video track");
    const duration = await input.computeDuration();
    if (!duration || duration < 0.5) return keep("no duration");
    const w = video.displayWidth;
    const h = video.displayHeight;
    const short = Math.min(w, h);
    const bps = (file.size * 8) / duration;
    // Already about as light as the result would be: uploaded as it is.
    if (bps <= videoBps * 1.5 && short <= SHORT_SIDE) return keep("already light");
    const outW = w <= h ? SHORT_SIDE : Math.round((SHORT_SIDE * w) / Math.max(h, 1));
    const outH = w <= h ? Math.round((SHORT_SIDE * h) / Math.max(w, 1)) : SHORT_SIDE;
    if (!(await mb.canEncodeVideo("avc", { width: outW, height: outH, bitrate: videoBps }))) return keep("no H.264 encoder");

    // Only the shorter side is set: the other follows the video's own shape (never stretched).
    const size = short > SHORT_SIDE ? (w <= h ? { width: SHORT_SIDE } : { height: SHORT_SIDE }) : {};
    // The main sound: the first track the browser can read (AAC first). Newer iPhones add a second,
    // spatial-audio track for Apple devices that browsers can't read; it isn't kept.
    const tracks = await input.getAudioTracks();
    const sound = tracks.find((t) => t.codec === "aac") ?? tracks.find((t) => t.codec) ?? null;
    const hasSound = tracks.length > 0;
    if (hasSound && !sound) return keep("sound in a format this phone can't read");

    /** The encode at the given video bitrate; otherwise why it couldn't be done (then the original goes up). */
    const encode = async (highProfile: boolean): Promise<ArrayBuffer | { failed: string; stalled?: boolean }> => {
      const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
      const conversion = await mb.Conversion.init({
        input,
        output,
        video: (track) => (track.id !== video.id ? { discard: true } : { ...size, codec: "avc", quality: new mb.Quality({ bitrate: videoBps, bitrateMode: "constant" }), frameRate: 30, keyFrameInterval: 1, forceTranscode: true }),
        // Sound is copied as it is (phone audio is already small, ~128 kbps), so no audio encoder is
        // needed; re-encoded to AAC only if the file's sound can't go in an MP4 as it is.
        audio: (track) => (track.id !== sound?.id ? { discard: true } : track.codec === "aac" || track.codec === "mp3" ? {} : { codec: "aac", bitrate: AUDIO_BPS }),
        showWarnings: false,
      });
      // Never lose the picture or the main sound: if either can't be converted, the original goes up.
      const lost = conversion.discardedTracks.filter((d) => d.reason !== "discarded_by_user");
      if (!conversion.isValid || lost.length) {
        const why = lost.map((d) => `${d.track.type} ${d.track.codec ?? "unknown"}: ${d.reason.replace(/_/g, " ")}`);
        return { failed: `can't convert (${why.join("; ") || "no usable tracks"})` };
      }
      let lastProgress = performance.now();
      conversion.onProgress = (p) => {
        lastProgress = performance.now();
        onProgress?.(Math.round(p * 100));
      };
      let timer: ReturnType<typeof setInterval> | undefined;
      const stopped = new Promise<"timeout" | "stalled">((r) => {
        timer = setInterval(() => {
          if (performance.now() - t0 > MAX_MS) r("timeout");
          else if (performance.now() - lastProgress > STALL_MS) r("stalled");
        }, 500);
      });
      const restore = highProfile ? preferHighProfile() : undefined;
      try {
        const done = await Promise.race([conversion.execute().then(() => "ok" as const), stopped]);
        if (done !== "ok") {
          await conversion.cancel().catch(() => {});
          return done === "timeout" ? { failed: "too slow on this phone" } : { failed: "the encoder froze", stalled: true };
        }
        return output.target.buffer ?? { failed: "empty result" };
      } finally {
        clearInterval(timer);
        restore?.();
      }
    };

    let buf = await encode(high);
    // High profile froze (a Safari encoder bug): redo it with the default profile.
    if (high && "failed" in buf && buf.stalled) buf = await encode(false);
    if ("failed" in buf) return keep(buf.failed);
    if (buf.byteLength < 1000) return keep("empty result");
    // Never upload something worse: it must be clearly smaller and as long as the original.
    if (buf.byteLength > file.size * 0.85) return keep("not smaller");
    const check = new mb.Input({ source: new mb.BufferSource(buf), formats: mb.ALL_FORMATS });
    const outDuration = await check.computeDuration();
    if (!(await check.getPrimaryVideoTrack()) || Math.abs(outDuration - duration) > Math.max(1, duration * 0.05)) return keep("result didn't check out");
    if (hasSound && !(await check.getPrimaryAudioTrack())) return keep("sound missing");
    const name = file.name.replace(/\.[^.]+$/, "") + ".mp4";
    const out = new File([buf], name, { type: "video/mp4" });
    return { file: out, compressed: true, reason: "compressed", ms: Math.round(performance.now() - t0), before: file.size, after: out.size };
  } catch (e) {
    return keep(`error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
  }
}

/**
 * Sends the light copy made on this phone to numnum, which plays it directly (half the data of the
 * Cloudflare copy, one request to start). Best effort: if it fails, the reel plays from Cloudflare.
 */
export async function sendLightCopy(file: File, assetId: string, scope?: "creator"): Promise<boolean> {
  try {
    const q = new URLSearchParams({ assetId, ...(scope ? { scope } : {}) });
    const res = await fetch(`/api/reels/light?${q}`, { method: "POST", headers: { "content-type": "video/mp4" }, body: file });
    return res.ok;
  } catch {
    return false;
  }
}
