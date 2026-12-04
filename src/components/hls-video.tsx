"use client";

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type Hls from "hls.js";
import { playableSrc, reportedDownlink } from "@/lib/video-src";
import { claimEarlyVideo, isKept, sameVideo } from "@/components/customer/video-pool";

// Browsers without built-in HLS (Android/Chrome) need hls.js: start downloading it as soon as this
// module loads (during app start-up) instead of when the first reel mounts.
let hlsModule: Promise<typeof import("hls.js")> | null = null;
function loadHls() {
  hlsModule ??= import("hls.js");
  return hlsModule;
}
if (typeof window !== "undefined" && !document.createElement("video").canPlayType("application/vnd.apple.mpegurl")) void loadHls();

type Props = Omit<React.VideoHTMLAttributes<HTMLVideoElement>, "src"> & {
  src: string;
  onFatal?: () => void;
  /** Reuse this element (see customer/video-pool) instead of rendering a new <video>. */
  element?: HTMLVideoElement;
  /** Buffer well ahead (the reel on screen once the next one is ready); otherwise only ~4 s. */
  deepBuffer?: boolean;
};

// React event props forwarded to a pooled element as DOM listeners.
const EVENTS = { onTimeUpdate: "timeupdate", onWaiting: "waiting", onPlaying: "playing", onPause: "pause", onError: "error" } as const;
type EventProp = keyof typeof EVENTS;

/**
 * <video> that plays both MP4 and Cloudflare Stream HLS (.m3u8).
 * Safari/iOS play HLS natively; other browsers load hls.js on demand.
 * Buffering follows `preload`: "auto" buffers ahead, anything else stays light.
 */
/** The browser reports a slow connection (Android Chrome/WebView do; iPhones don't report it). */
function weakConnection() {
  const conn = (navigator as Navigator & { connection?: { downlink?: number; effectiveType?: string } }).connection;
  return !!conn && ((conn.downlink != null && conn.downlink < 5) || (conn.effectiveType != null && conn.effectiveType !== "4g"));
}

// This phone's real download speed (kbit/s), measured on the video segments themselves and shared
// by all reels. On a slow line (1–3 Mbps Wi-Fi is common), reels keep to a lighter quality and
// fetch less ahead, so the reel on screen and the next one get the bandwidth (as TikTok does);
// a fast line changes nothing.
let netKbps: number | null = null;
function noteSpeed(bytes: number, ms: number) {
  if (bytes < 30_000 || ms < 60) return; // tiny or from the phone's cache: says nothing about the line
  const k = (bytes * 8) / ms;
  netKbps = netKbps == null ? k : netKbps * 0.6 + k * 0.4;
}
function lineKbps(): number | null {
  if (netKbps != null) return netKbps;
  const d = (navigator as Navigator & { connection?: { downlink?: number } }).connection?.downlink;
  return d != null && d > 0 ? d * 1000 : null;
}
/** A slow line: reels fetch less ahead (see reel-feed). */
export function slowNetwork(): boolean {
  const k = lineKbps();
  return k != null ? k < 3000 : weakConnection();
}
/** The highest quality worth playing on this line (shorter side, px); null = no limit. */
function qualityCap(): number | null {
  const k = lineKbps();
  if (k == null) return null;
  return k < 1500 ? 360 : k < 3000 ? 480 : null;
}

export const HlsVideo = forwardRef<HTMLVideoElement, Props>(function HlsVideo({ src, onFatal, preload, element, deepBuffer, ...rest }, ref) {
  const ownRef = useRef<HTMLVideoElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const fatalRef = useRef(onFatal);
  fatalRef.current = onFatal;
  const handlers = useRef(rest);
  handlers.current = rest;
  const video = () => element ?? ownRef.current;
  useImperativeHandle(ref, () => video() as HTMLVideoElement, [element]); // eslint-disable-line react-hooks/exhaustive-deps
  const eager = preload === "auto";

  // Pooled element: move it into this slot and wire up attributes + listeners.
  useLayoutEffect(() => {
    if (!element || !hostRef.current) return;
    const v = element;
    claimEarlyVideo(v);
    v.className = rest.className ?? "";
    if (rest.poster) v.poster = rest.poster;
    else v.removeAttribute("poster");
    v.loop = !!rest.loop;
    v.preload = (preload ?? "metadata") as HTMLVideoElement["preload"];
    hostRef.current.appendChild(v);
    const bound = (Object.keys(EVENTS) as EventProp[]).map((k) => {
      const fn = (e: Event) => (handlers.current[k] as ((e: unknown) => void) | undefined)?.(e);
      v.addEventListener(EVENTS[k], fn);
      return () => v.removeEventListener(EVENTS[k], fn);
    });
    return () => {
      bound.forEach((off) => off());
      if (v.parentNode === hostRef.current) v.remove();
    };
  }, [element]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (element) element.muted = !!rest.muted;
  }, [element, rest.muted]);

  useEffect(() => {
    if (element) element.preload = (preload ?? "metadata") as HTMLVideoElement["preload"];
  }, [element, preload]);

  useEffect(() => {
    const v = video();
    if (!v) return;
    const isHls = /\.m3u8(\?|$)/.test(src);
    if (!isHls || v.canPlayType("application/vnd.apple.mpegurl")) {
      // The page's early <video>, or one set aside / loaded in advance, may already hold this
      // video: don't restart it.
      const want = playableSrc(src, reportedDownlink());
      // The page's early <video> already plays this reel, possibly from the copy kept on the phone
      // (a blob: address): keep it. Any other video replaces it.
      const early = v.dataset.nnFor === want && !!v.getAttribute("src");
      if (!early && (!v.getAttribute("src") || !sameVideo(v.src, new URL(want, location.href).href))) {
        v.src = want;
        delete v.dataset.nnFor;
      }
      return () => {
        if (isKept(v)) return void v.pause(); // set aside to come back to: keep what it downloaded
        v.pause();
        v.removeAttribute("src");
        v.load();
      };
    }
    let cancelled = false;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    loadHls().then(({ default: HlsLib }) => {
      if (cancelled) return;
      if (!HlsLib.isSupported()) {
        fatalRef.current?.();
        return;
      }
      // Reels waiting their turn fetch just their first seconds; the one on screen buffers further.
      const ahead = saveData || slowNetwork() ? 6 : 12;
      const hls = new HlsLib({ maxBufferLength: 4, maxMaxBufferLength: 30, capLevelToPlayerSize: true, startLevel: -1, autoStartLoad: eager, startFragPrefetch: true });
      aheadRef.current = ahead;
      if (deepRef.current) hls.config.maxBufferLength = ahead;
      hls.on(HlsLib.Events.ERROR, (_e, d) => d.fatal && fatalRef.current?.());
      // Keep the quality within what the line carries, re-checked as the measured speed changes.
      const shortSide = (l: { width?: number; height?: number }) => Math.min(l.width || l.height || 0, l.height || l.width || 0);
      const applyCap = () => {
        const cap = saveData ? 360 : qualityCap();
        const fits = cap == null ? -1 : hls.levels.reduce((best, l, i) => (shortSide(l) <= cap && (best < 0 || l.bitrate > hls.levels[best].bitrate) ? i : best), -1);
        if (hls.autoLevelCapping !== fits) hls.autoLevelCapping = fits;
      };
      hls.on(HlsLib.Events.FRAG_LOADED, (_e, d) => {
        const st = d.frag.stats;
        noteSpeed(st.loaded, st.loading.end - st.loading.start);
        applyCap();
      });
      // Start at about 540p so the first frame comes quickly; hls.js then raises the quality as the
      // connection allows (what TikTok/Instagram do). iPhones choose their own start level.
      hls.on(HlsLib.Events.MANIFEST_PARSED, (_e, d) => {
        // On a weak connection (the phone reports it) start lower still, so the first frame comes fast.
        const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
        // "540p" is the shorter side: reels are portrait, so a 540p rendition is 540×960.
        const levels = d.levels.map((l, i) => ({ h: Math.min(l.width || l.height || 0, l.height || l.width || 0), i })).filter((l) => l.h);
        // 3G-class connections start at the lightest rendition; quality rises from there.
        const k = lineKbps();
        const cap = (k != null && k < 1500) || (conn?.downlink != null && conn.downlink < 2) ? Math.min(...levels.map((l) => l.h)) : (k != null && k < 3000) || weakConnection() || saveData ? 360 : 540;
        applyCap();
        const light = levels.filter((l) => l.h <= cap).sort((a, b) => b.h - a.h)[0];
        if (!light) return;
        hls.startLevel = light.i;
        // Held there for the first segment: hls.js would otherwise judge the connection by the
        // segments it just got from the browser cache (instant), jump to the top quality and keep
        // the first frame waiting for it. Automatic again once the first frame is buffered.
        hls.loadLevel = light.i;
        hls.once(HlsLib.Events.FRAG_BUFFERED, () => {
          hls.loadLevel = -1;
        });
      });
      hls.loadSource(src);
      hls.attachMedia(v);
      hlsRef.current = hls;
    });
    return () => {
      cancelled = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      if (element) {
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
    };
  }, [src, element]); // eslint-disable-line react-hooks/exhaustive-deps

  // Deeper buffer only when allowed (see deepBuffer); hls.js picks the new limit up on its next load.
  const deepRef = useRef(!!deepBuffer);
  const aheadRef = useRef(12);
  deepRef.current = !!deepBuffer;
  useEffect(() => {
    const hls = hlsRef.current;
    if (hls) hls.config.maxBufferLength = deepBuffer ? (slowNetwork() ? 6 : aheadRef.current) : 4;
  }, [deepBuffer]);

  // the next reel starts buffering once it becomes the preload target
  useEffect(() => {
    if (eager) hlsRef.current?.startLoad();
  }, [eager]);

  if (element) return <div ref={hostRef} className="absolute inset-0" />;
  return <video ref={ownRef} preload={preload} {...rest} />;
});
