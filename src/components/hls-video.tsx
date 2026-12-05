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
// Connection speed (bits/s), measured on reel downloads and shared by every player, so each new
// reel starts at the right quality straight away. Smoothed so one slow or fast segment doesn't swing it.
let measuredBps: number | null = null;
function noteSpeed(bps: number) {
  measuredBps = measuredBps == null ? bps : measuredBps * 0.6 + bps * 0.4;
}
/** Best guess of the line speed: measured, else what the phone reports, else a cautious 2.5 Mbps. */
function lineEstimate() {
  if (measuredBps != null) return measuredBps;
  const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
  // Chrome reports downlink in Mbps (capped at 10); a cautious middle when nothing is known.
  return conn?.downlink ? conn.downlink * 1_000_000 : 2_500_000;
}

/** The browser reports a slow connection (Android Chrome/WebView do; iPhones don't report it). */
function weakConnection() {
  const conn = (navigator as Navigator & { connection?: { downlink?: number; effectiveType?: string } }).connection;
  return !!conn && ((conn.downlink != null && conn.downlink < 5) || (conn.effectiveType != null && conn.effectiveType !== "4g"));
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
      if (!v.getAttribute("src") || !sameVideo(v.src, new URL(want, location.href).href)) v.src = want;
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
      const ahead = saveData || weakConnection() ? 6 : 12;
      // Each reel starts at the best quality the measured connection carries (720p on 4G/5G/Wi-Fi,
      // and on 3G for light reels), not at a fixed low quality: a new player would otherwise assume
      // ~0.5 Mbps and show the first seconds of every reel blurry, even on 5G.
      const estimate = lineEstimate();
      const hls = new HlsLib({ maxBufferLength: 4, maxMaxBufferLength: 30, capLevelToPlayerSize: true, startLevel: -1, autoStartLoad: eager, startFragPrefetch: true, abrEwmaDefaultEstimate: estimate });
      aheadRef.current = ahead;
      if (deepRef.current) hls.config.maxBufferLength = ahead;
      hls.on(HlsLib.Events.ERROR, (_e, d) => d.fatal && fatalRef.current?.());
      // The connection speed measured on real downloads carries over to the next reels.
      hls.on(HlsLib.Events.FRAG_LOADED, (_e, d) => {
        const st = d.frag.stats;
        const ms = st.loading.end - st.loading.start;
        // Segments that came from the browser cache or a preload already done (near-instant) say
        // nothing about the connection.
        if (ms > 60 && st.loaded > 50_000) noteSpeed((st.loaded * 8 * 1000) / ms);
      });
      hls.on(HlsLib.Events.MANIFEST_PARSED, (_e, d) => {
        // The best rendition (up to 720p, shorter side: reels are portrait) whose bitrate fits in
        // about 70% of the speed, so its first segment arrives quickly; the lightest otherwise.
        const budget = (saveData ? Math.min(estimate, 800_000) : estimate) * 0.7;
        const levels = d.levels.map((l, i) => ({ h: Math.min(l.width || l.height || 0, l.height || l.width || 0), bps: l.bitrate, i })).filter((l) => l.h && l.h <= 720);
        if (!levels.length) return;
        // Below ~2 Mbps the next reels must be ready the moment they're swiped to: they start at the
        // lightest quality (a few hundred KB) and sharpen as they play, as before.
        const fits = estimate < 2_000_000 ? undefined : levels.filter((l) => l.bps <= budget).sort((a, b) => b.h - a.h || b.bps - a.bps)[0];
        const start = fits ?? levels.sort((a, b) => a.bps - b.bps)[0];
        hls.startLevel = start.i;
        // Held there for the first segment: hls.js would otherwise judge the connection by segments
        // it just got from the browser cache (instant) and jump to a level the line can't carry.
        // Automatic again once the first frame is buffered.
        hls.loadLevel = start.i;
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
    if (hls) hls.config.maxBufferLength = deepBuffer ? aheadRef.current : 4;
  }, [deepBuffer]);

  // the next reel starts buffering once it becomes the preload target
  useEffect(() => {
    if (eager) hlsRef.current?.startLoad();
  }, [eager]);

  if (element) return <div ref={hostRef} className="absolute inset-0" />;
  return <video ref={ownRef} preload={preload} {...rest} />;
});
