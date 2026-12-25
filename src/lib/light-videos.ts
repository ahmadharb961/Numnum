// Reels re-encoded as one light, ready-to-play MP4 (720p, about 1.6 Mbps at most, 1-second keyframes,
// fast start): half the data of Cloudflare Stream's 720p for the same picture, and one request
// instead of four before the first frame. Served from numnum.me (/light/<video id>.mp4, cached by
// the CDN and phones). Reels not listed here keep playing from Cloudflare.
import { LIGHT_VIDEO_IDS } from "./light-video-ids";

const LIGHT = new Set<string>(LIGHT_VIDEO_IDS);
const STREAM = /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/([a-f0-9]{32})\/manifest\/video\.m3u8/;

/** The light MP4 for a reel's Cloudflare video, when there is one; otherwise the address unchanged. */
/** Off: numnum's host (Hostinger) couldn't deliver video reliably to phones in Lebanon, so every reel
 *  plays from Cloudflare Stream. The light files are kept for a better host later. */
const LIGHT_ENABLED = false;

export function lightVideoUrl(url: string | null | undefined): string | null {
  if (!url) return url ?? null;
  if (!LIGHT_ENABLED) return url;
  const uid = url.match(STREAM)?.[1];
  return uid && LIGHT.has(uid) ? `/light/${uid}-v2.mp4` : url; // -v2: with sound (the first copies had none and phones keep files)
}
