// Reels re-encoded as one light, ready-to-play MP4 (720p, about 1.6 Mbps at most, 1-second keyframes,
// fast start): half the data of Cloudflare Stream's 720p for the same picture, and one request
// instead of four before the first frame. Served from numnum.me (/light/<video id>.mp4, cached by
// the CDN and phones). Reels not listed here keep playing from Cloudflare.
import { LIGHT_VIDEO_IDS } from "./light-video-ids";
import { HLS_VIDEO_IDS } from "./hls-video-ids";

const LIGHT = new Set<string>(LIGHT_VIDEO_IDS);
const HLS = new Set<string>(HLS_VIDEO_IDS);
/** Cloudflare R2 behind Cloudflare's CDN (cached in Beirut / Marseille): adaptive-quality reels. */
const VIDEO_CDN = (process.env.R2_PUBLIC_URL || "https://v.oviff.com").replace(/\/+$/, "");
/** On: automatic quality (360/480/720p) won on a 3 Mbps Lebanese Wi-Fi: 0.3 s after a swipe, 0 freezes (Dec 25). */
const HLS_ENABLED = true;
const STREAM = /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/([a-f0-9]{32})\/manifest\/video\.m3u8/;

/** The light MP4 for a reel's Cloudflare video, when there is one; otherwise the address unchanged. */
/** On: on the owner's iPhone, light files started in 0.25 s where Cloudflare Stream stalled (Dec 25).
 *  They can stall for a few minutes while a numnum update is being published. */
const LIGHT_ENABLED = true;

/** A reel's own R2 copy (set by the server when it copies a new reel; see hls-copy.ts). */
const R2_COPY = /^https:\/\/[^/]+\/hls\/[A-Za-z0-9_-]+\/master\.m3u8$/;

export function lightVideoUrl(url: string | null | undefined, copy?: string | null): string | null {
  if (!url) return url ?? null;
  if (HLS_ENABLED && copy && R2_COPY.test(copy)) return copy;
  const uid = url.match(STREAM)?.[1];
  if (uid && HLS_ENABLED && HLS.has(uid)) return `${VIDEO_CDN}/hls/${uid}/master.m3u8`;
  return lightMp4Url(url);
}

/** The single light MP4 (or the address unchanged): the backup when the adaptive copy fails. */
export function lightMp4Url(url: string | null | undefined): string | null {
  if (!url) return url ?? null;
  if (!LIGHT_ENABLED) return url;
  const uid = url.match(STREAM)?.[1];
  return uid && LIGHT.has(uid) ? `/light/${uid}-v2.mp4` : url; // -v2: with sound (the first copies had none and phones keep files)
}

/** What to play if the main address fails: the light MP4, else Cloudflare Stream; null when it would be the same. */
export function backupVideoUrl(url: string | null | undefined, copy?: string | null): string | null {
  const main = lightVideoUrl(url, copy);
  if (!url || !main) return null;
  const light = lightMp4Url(url);
  if (light && light !== main) return light;
  return url !== main ? url : null;
}
