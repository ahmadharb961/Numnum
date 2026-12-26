// Which address a reel plays. Every reel is uploaded to Cloudflare Stream, and gets an automatic-
// quality copy (360p–720p HLS in short pieces) on Cloudflare R2 at v.oviff.com, cached in Beirut /
// Marseille: made on the uploader's phone (lib/hls-package.ts), or else copied from Stream by the
// server (server/hls-copy.ts). The copy's address is kept in reels.mp4Url. The phone picks the
// quality by its own speed; on a 3 Mbps Lebanese Wi-Fi this started 0.3 s after a swipe with no
// freezes, where Stream's own delivery stalled (Dec 25, 2026).

/** An R2 copy: https://<video host>/hls/<id>/master.m3u8 (m.m3u8 for the first 25 reels). Anything else in mp4Url is ignored. */
const R2_COPY = /^https:\/\/[^/]+\/hls\/[A-Za-z0-9_-]+\/(master|m)\.m3u8$/;

/** What a reel plays: its R2 copy when it has one, else its Stream (or local) address. */
export function reelVideoUrl(url: string | null | undefined, copy?: string | null): string | null {
  if (!url) return null;
  return copy && R2_COPY.test(copy) ? copy : url;
}

/** What to play if that fails: Stream, when the reel plays its R2 copy; null otherwise. */
export function reelBackupUrl(url: string | null | undefined, copy?: string | null): string | null {
  if (!url) return null;
  return reelVideoUrl(url, copy) !== url ? url : null;
}
