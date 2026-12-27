"use client";

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { onAppLeaveReturn } from "@/lib/app-return";
import { playableSrc, playsHlsNatively, reportedDownlink } from "@/lib/video-src";
import { claimEarlyVideo, isKept, sameVideo } from "@/components/customer/video-pool";

// Browsers that play reels through hls.js (Android/Chrome, and iPhones on iOS 17.1+): start
// downloading it as soon as this module loads (during app start-up), not when the first reel mounts.
let hlsModule: Promise<typeof import("hls.js")> | null = null;
function loadHls() {
  hlsModule ??= import("hls.js");
  return hlsModule;
}
if (typeof window !== "undefined" && !playsHlsNatively()) void loadHls();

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
/**
 * The connection speed measured on the previous reels (bits/s), kept for the whole visit. Each reel
 * starts at the quality that speed carries, so it doesn't start at 480p and switch to 720p a
 * second later: on iPhones that switch restarts the decoder and shows as a short pause (Dec 26).
 */
let measuredBps: number | null = null;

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
  const eagerRef = useRef(eager);
  eagerRef.current = eager;
  // Restart of the player after the app was in the background (see below): where to resume, and
  // whether it was playing.
  const [revive, setRevive] = useState(0);
  const resumeRef = useRef<{ at: number; play: boolean } | null>(null);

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
    if (!isHls || playsHlsNatively(v)) {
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
    let keepLoading: number | undefined;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    loadHls().then(({ default: HlsLib }) => {
      if (cancelled) return;
      // Safari's own player when hls.js can't run here or fails (iPhones only; elsewhere the reel
      // falls back to its backup address).
      const safari = () => {
        if (!v.canPlayType("application/vnd.apple.mpegurl")) return false;
        const playing = !v.paused;
        hlsRef.current?.destroy();
        hlsRef.current = null;
        v.src = playableSrc(src, reportedDownlink());
        if (playing) void v.play().catch(() => {});
        return true;
      };
      if (!HlsLib.isSupported()) {
        if (!safari()) fatalRef.current?.();
        return;
      }
      // iPhones' ManagedMediaSource needs AirPlay off on the element.
      v.disableRemotePlayback = true;
      const iphone = v.canPlayType("application/vnd.apple.mpegurl") !== "";
      // Reels waiting their turn fetch just their first seconds; the one on screen buffers further.
      const ahead = saveData || weakConnection() ? 6 : 12;
      const resume = resumeRef.current;
      resumeRef.current = null;
      const hls = new HlsLib({ maxBufferLength: 4, maxMaxBufferLength: 30, capLevelToPlayerSize: true, startLevel: -1, autoStartLoad: eager || !!resume, startFragPrefetch: true, ...(measuredBps ? { abrEwmaDefaultEstimate: measuredBps } : {}), ...(resume ? { startPosition: resume.at } : {}) });
      if (resume?.play) v.addEventListener("canplay", () => void v.play().catch(() => {}), { once: true });
      aheadRef.current = ahead;
      if (deepRef.current) hls.config.maxBufferLength = ahead;
      hls.on(HlsLib.Events.ERROR, (_e, d) => {
        if (d.fatal) return void (!safari() && fatalRef.current?.());
        // iPhones: the line can't keep up with this quality (playback ran out): automatic from now on.
        if (iphone && d.details === HlsLib.ErrorDetails.BUFFER_STALLED_ERROR && hls.loadLevel !== -1) hls.loadLevel = -1;
      });
      // Learn the connection's speed from pieces that really came over the network (not the cache).
      hls.on(HlsLib.Events.FRAG_LOADED, (_e, d) => {
        const st = d.frag.stats;
        const ms = st.loading.end - st.loading.first;
        if (st.loaded > 50_000 && ms >= 5 && hls.bandwidthEstimate > 0) measuredBps = hls.bandwidthEstimate; // under 5 ms: the phone's cache
      });
      // Start at about 540p so the first frame comes quickly; hls.js then raises the quality as the
      // connection allows (what TikTok/Instagram do). iPhones choose their own start level.
      hls.on(HlsLib.Events.MANIFEST_PARSED, (_e, d) => {
        // On a weak connection (the phone reports it) start lower still, so the first frame comes fast.
        const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
        // "540p" is the shorter side: reels are portrait, so a 540p rendition is 540×960.
        const levels = d.levels.map((l, i) => ({ h: Math.min(l.width || l.height || 0, l.height || l.width || 0), i })).filter((l) => l.h);
        // 3G-class connections start at the lightest rendition; quality rises from there.
        const cap = conn?.downlink != null && conn.downlink < 2 ? Math.min(...levels.map((l) => l.h)) : weakConnection() || saveData ? 360 : 540;
        // Speed already measured on earlier reels: start at the quality it carries (as hls.js would
        // switch to anyway), with the declared bandwidth (720p is declared cautiously, see hls-master).
        const known = measuredBps && !saveData ? d.levels.map((l, i) => ({ b: l.bitrate, h: Math.min(l.width || l.height || 0, l.height || l.width || 0), i })).filter((l) => l.b && l.b <= measuredBps! * 0.6).sort((a, b) => b.h - a.h)[0] : undefined;
        const light = known ?? levels.filter((l) => l.h <= cap).sort((a, b) => b.h - a.h)[0];
        if (!light) return;
        hls.startLevel = light.i;
        // Held there for the first segment: hls.js would otherwise judge the connection by the
        // segments it just got from the browser cache (instant), jump to the top quality and keep
        // the first frame waiting for it. Automatic again once the first frame is buffered.
        hls.loadLevel = light.i;
        // iPhones, once the speed is known: one quality for the whole reel (each switch restarts the
        // iPhone's decoder and shows as a short pause, Dec 26). It only steps down if the reel is
        // about to run out (below). Before that (the first reels), automatic as everywhere else.
        if (iphone && known) return;
        hls.once(HlsLib.Events.FRAG_BUFFERED, () => {
          hls.loadLevel = -1;
        });
      });
      hls.loadSource(src);
      hls.attachMedia(v);
      hlsRef.current = hls;
      // iPhones (ManagedMediaSource) tell the player to stop downloading a video that isn't on
      // screen, and hls.js obeys: the next reels sat with nothing loaded and swipes waited 1.5–2.8 s
      // (Dec 26). While a reel is meant to load ahead, resume it until its first seconds are in.
      if (typeof (window as Window & { ManagedMediaSource?: unknown }).ManagedMediaSource === "function") {
        keepLoading = window.setInterval(() => {
          const h = hlsRef.current;
          if (!h) return;
          let ahead = 0;
          for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5) ahead = Math.max(ahead, v.buffered.end(i) - v.currentTime);
          if (eagerRef.current && ahead < 4) h.resumeBuffering();
          // A reel held at one quality (below) steps down before it would freeze, not after.
          if (iphone && !v.paused && h.loadLevel > 0 && ahead < 1 && v.currentTime > 0.5) h.loadLevel = -1;
        }, 250);
      }
    });
    return () => {
      window.clearInterval(keepLoading);
      cancelled = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      if (element) {
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
    };
  }, [src, element, revive]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back from another app: the iPhone paused the video, and may have shut down the player's video
  // pipeline (ManagedMediaSource), so the reel stayed frozen (Dec 27). Resume loading; if the
  // picture still can't move 1.5 s later, start this reel's player again where it was.
  useEffect(() => {
    let check: number | undefined;
    let leftAt = 0;
    let wasPlaying = false;
    const off = onAppLeaveReturn(
      () => {
        window.clearTimeout(check);
        const v = video();
        leftAt = Date.now();
        wasPlaying = !!v && !v.paused;
      },
      (how) => {
        const v = video();
        const hls = hlsRef.current;
        if (!v || !hls) return;
        const before = { paused: v.paused, rs: v.readyState, ns: v.networkState, err: v.error?.code ?? 0, t: +v.currentTime.toFixed(2) };
        const play = wasPlaying || eagerRef.current;
        // Always start the player again where it was: after the app was away, the iPhone may have
        // shut down its video pipeline while the video still reports that it's fine (Dec 27).
        resumeRef.current = { at: v.currentTime, play: wasPlaying };
        setRevive((n) => n + 1);
        if (!wasPlaying) return;
        window.clearTimeout(check);
        const t1 = v.currentTime;
        check = window.setTimeout(() => {
          const now = video();
          const moved = !!now && !now.paused && now.currentTime !== t1;
          // What happened on the real phone, so a failure can be seen and fixed (no personal data).
          const body = JSON.stringify({ kind: "return", how, awayMs: Math.min(600_000, leftAt ? Date.now() - leftAt - 3000 : 0), before, after: { paused: now?.paused ?? null, rs: now?.readyState ?? 0, err: now?.error?.code ?? 0, t: +(now?.currentTime ?? 0).toFixed(2) }, moved, play });
          void fetch("/api/reel-timing", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
        }, 3000);
      },
    );
    return () => {
      window.clearTimeout(check);
      off();
    };
  }, [element]); // eslint-disable-line react-hooks/exhaustive-deps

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
