/**
 * The exact URL a reel's <video> loads. iPhones choose their own first quality for HLS and often
 * start high, which is slow on 4G/3G; Cloudflare Stream takes a bandwidth hint (Mbps) for the first
 * rendition, and quality then rises as the connection allows. Shared by the server (to start the
 * first reel from the page itself) and the player, so both load the very same URL.
 */
export function playableSrc(src: string, downlinkMbps?: number | null): string {
  if (!/\.m3u8(\?|$)/.test(src) || !/\.cloudflarestream\.com\//.test(src) || /[?&]clientBandwidthHint=/.test(src)) return src;
  return `${src}${src.includes("?") ? "&" : "?"}clientBandwidthHint=${startHint(downlinkMbps)}`;
}

/** Mbps hint for the first rendition: a share of the measured speed where the phone reports it
 *  (Android Chrome, up to 720p), else 1.5: iPhones start every reel with the first rendition
 *  listed and wait for a few seconds of it before playing, so they start at 480p (half the bytes
 *  of 720p) and step up by themselves a moment later. Kept in sync with firstReelBootScript. */
/** iPhones don't report their speed: 480p first (Cloudflare lists the closest rendition first). */
export const UNREPORTED_HINT = 1.5;

export function startHint(downlinkMbps?: number | null): number {
  if (!downlinkMbps || !(downlinkMbps > 0)) return UNREPORTED_HINT;
  return Math.max(0.3, Math.min(1.8, Math.round(downlinkMbps * 0.6 * 10) / 10));
}

/** The connection speed the browser reports, in Mbps (Android Chrome; iPhones don't report it). */
export function reportedDownlink(): number | null {
  if (typeof navigator === "undefined") return null;
  const d = (navigator as Navigator & { connection?: { downlink?: number } }).connection?.downlink;
  return typeof d === "number" && d > 0 ? d : null;
}

/**
 * iPhones with ManagedMediaSource (iOS 17.1+) play reels through hls.js, like Android, so numnum
 * decides how much of each reel to load ahead instead of Safari (whose player paused 1–2 s right
 * after many starts, Dec 26). Older iPhones keep Safari's own player. false: Safari's player again.
 */
export const IPHONE_HLSJS = true;

/**
 * Once numnum has been in the background, iPhones use their own (Safari) player for the rest of the
 * session: on a real iPhone (Dec 27) hls.js's video pipeline never loaded again after coming back
 * from another app, even after a reload, so every reel stayed black. Safari's player comes back.
 */
let wentToBackground = false;
function afterBackground(): boolean {
  if (wentToBackground) return true;
  try {
    wentToBackground = sessionStorage.getItem("nn_native_hls") === "1";
  } catch {}
  return wentToBackground;
}
export function markWentToBackground() {
  wentToBackground = true;
  try {
    sessionStorage.setItem("nn_native_hls", "1");
  } catch {}
}

/**
 * Chrome or Edge on a computer. Since late 2026 they play HLS with their own player too, and say so,
 * so numnum handed them reels as if they were Safari. Their player started each reel at the first
 * listed quality (480p) and froze the picture for its whole first 2-second piece while switching
 * up (Dec 29, Chrome 159 on Windows). They keep playing reels through numnum's player (hls.js).
 * Phones, tablets and the apps are not affected by this.
 */
export const CHROMIUM_COMPUTER_RE = /Chrome\/|Chromium\/|Edg\//;
export const NOT_COMPUTER_RE = /Android|Mobi|iPhone|iPad|CriOS|EdgiOS|FxiOS|SamsungBrowser|NumnumApp\//;
export function chromiumComputer(): boolean {
  if (typeof navigator === "undefined") return false;
  return CHROMIUM_COMPUTER_RE.test(navigator.userAgent) && !NOT_COMPUTER_RE.test(navigator.userAgent);
}

/** This browser plays HLS with its own player (Safari), not through hls.js. */
export function playsHlsNatively(v?: HTMLVideoElement): boolean {
  if (typeof document === "undefined") return false;
  if (!(v ?? document.createElement("video")).canPlayType("application/vnd.apple.mpegurl")) return false;
  if (chromiumComputer()) return false;
  // The app's own video engine plays reels (native-reels.ts): no Safari player tricks.
  if ((window as unknown as { Capacitor?: { Plugins?: { ReelPlayer?: unknown } } }).Capacitor?.Plugins?.ReelPlayer) return false;
  if (afterBackground()) return true;
  return !(IPHONE_HLSJS && typeof (window as Window & { ManagedMediaSource?: unknown }).ManagedMediaSource === "function");
}
