// Reels compressed on the uploader's phone before they leave it, as TikTok and Instagram do: 720p at
// about 1.5 Mbps (camera videos are 2.5–15 Mbps, often 1080p or 4K). Every phone does its own reel in a
// few seconds with its built-in video encoder (WebCodecs), so it scales with the number of uploaders,
// costs nothing on the server, and the upload itself is 3–10× smaller (faster on 4G).
//
// Safe by design: whenever anything is missing or goes wrong (older phone, unusual file, too slow),
// the original file is uploaded exactly as before.

/** The shorter side of the compressed reel (portrait reels: 720 × 1280). */
const SHORT_SIDE = 720;
/** Video bitrate aimed at. */
export const VIDEO_BPS = 1_500_000;
const AUDIO_BPS = 96_000;
/** H.264 High profile, level 4.0 (720p and 1080p at 30 fps). */
const HIGH_PROFILE = "avc1.640028";
/** Give up (upload the original) if compressing takes longer than this. */
const MAX_MS = 120_000;

export type CompressResult = { file: File; compressed: boolean; reason: string; ms: number; before: number; after: number };

export async function compressForUpload(file: File, onProgress?: (pct: number) => void, videoBps = VIDEO_BPS): Promise<CompressResult> {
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
    // H.264 "High" profile (what video apps use) when the phone offers it: noticeably sharper than the
    // default "Baseline" (made for video calls) at the same size.
    const high = await VideoEncoder.isConfigSupported({ codec: HIGH_PROFILE, width: outW, height: outH, bitrate: videoBps, framerate: 30 })
      .then((r) => !!r.supported)
      .catch(() => false);

    // Only the shorter side is set: the other follows the video's own shape (never stretched).
    const size = short > SHORT_SIDE ? (w <= h ? { width: SHORT_SIDE } : { height: SHORT_SIDE }) : {};
    // The main sound: the first track the browser can read (AAC first). Newer iPhones add a second,
    // spatial-audio track for Apple devices that browsers can't read; it isn't kept.
    const tracks = await input.getAudioTracks();
    const sound = tracks.find((t) => t.codec === "aac") ?? tracks.find((t) => t.codec) ?? null;
    const hasSound = tracks.length > 0;
    if (hasSound && !sound) return keep("sound in a format this phone can't read");

    /** The encode at the given video bitrate; otherwise why it couldn't be done (then the original goes up). */
    const encode = async (videoBps: number, from: number, to: number): Promise<ArrayBuffer | { failed: string }> => {
      const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
      const conversion = await mb.Conversion.init({
        input,
        output,
        video: (track) => (track.id !== video.id ? { discard: true } : { ...size, codec: "avc", ...(high ? { fullCodecString: HIGH_PROFILE } : {}), quality: new mb.Quality({ bitrate: videoBps, bitrateMode: "constant" }), frameRate: 30, forceTranscode: true }),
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
      conversion.onProgress = (p) => onProgress?.(Math.round(from + p * (to - from)));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const left = MAX_MS - (performance.now() - t0);
      const timedOut = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), Math.max(left, 1000))));
      const done = await Promise.race([conversion.execute().then(() => "ok" as const), timedOut]);
      clearTimeout(timer);
      if (done === "timeout") {
        await conversion.cancel().catch(() => {});
        return { failed: "too slow on this phone" };
      }
      return output.target.buffer ?? { failed: "empty result" };
    };

    const buf = await encode(videoBps, 0, 100);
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
