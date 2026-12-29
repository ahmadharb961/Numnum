"use client";

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { onAppLeaveReturn } from "@/lib/app-return";
import { nativePreload, nativeReels, nativize } from "@/lib/native-reels";
import { chromiumComputer, playableSrc, playsHlsNatively, reportedDownlink } from "@/lib/video-src";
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

  // Browsers (Android phones, and desktop Chrome on some computers) can start a reel's sound before
  // its first picture is on screen. So the sound waits
  // until the picture is up (requestVideoFrameCallback: the first frame reached the screen), as in
  // TikTok and Instagram, so a reel never talks over its cover photo.
  const wantMuted = useRef(!!rest.muted);
  wantMuted.current = !!rest.muted;
  const holdSound = useRef(false);
  useEffect(() => {
    // (Computers: the element's muted is what's wanted; the hold below is applied underneath it.)
    if (element) element.muted = !!rest.muted || (holdSound.current && /Android/i.test(navigator.userAgent));
  }, [element, rest.muted]);
  useEffect(() => {
    const v = element;
    // Not the iPhone app: its reels play in the phone's own player, which already starts them in step.
    // Only Android (phones and the app) and Chrome/Edge on computers. Never Safari (iPhone, iPad or
    // Mac): Safari allows a reel's sound only when it's turned on right at the tap or swipe, so a
    // sound turned on later stayed off for good (Dec 29: Classic Cheeseburger played silent).
    const android = /Android/i.test(navigator.userAgent);
    if (!v || !("requestVideoFrameCallback" in v) || !(android || chromiumComputer())) return;
    let pictureUp = false;
    let timer = 0;
    const release = () => {
      clearTimeout(timer);
      if (!holdSound.current) return;
      holdSound.current = false;
      v.muted = wantMuted.current;
    };
    // Computers: every time a reel starts, its sound waits for a new picture after the start (a reel
    // loaded ahead already shows a still first frame, and the sound used to run while that frame
    // stood still). Turning the sound on in the meantime waits too.
    if (!android) {
      // The element's own "muted" is what anyone asks for (the reel list, the sound button); the
      // sound actually plays only when that's off AND the picture is moving.
      const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted")!;
      let wanted = real.get!.call(v) as boolean;
      const apply = () => real.set!.call(v, wanted || holdSound.current);
      Object.defineProperty(v, "muted", {
        configurable: true,
        get: () => wanted,
        set: (x: boolean) => {
          wanted = !!x;
          apply();
        },
      });
      const done = () => {
        clearTimeout(timer);
        holdSound.current = false;
        apply();
      };
      // Computers can run a reel's clock (and its sound) while the picture is still catching up after
      // the start: the first frame stands still, then the picture jumps ahead. So the sound waits until
      // the picture is really moving and in step with the clock (a frame shown after the first one,
      // within 0.12 s of the playback time); at most 3 s, so a reel is never kept silent.
      let run = 0;
      let pausedAt = 0;
      // Report each start from this computer (how long the picture stood still, and the state the
      // reel was in when it started), so the cause of a freeze is measured on the real computer.
      const report = (lag: string, info: string) => {
        const w = window as unknown as { __nnLagReports?: number };
        w.__nnLagReports = (w.__nnLagReports ?? 0) + 1;
        if (w.__nnLagReports > 25) return;
        const q = v.getVideoPlaybackQuality?.();
        void fetch("/api/reel-timing", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "native", diag: `desktop start: picture moved after ${lag} | ${info} | dropped ${q?.droppedVideoFrames ?? "?"}/${q?.totalVideoFrames ?? "?"} | ${(v.currentSrc || "").slice(-34)} | ${navigator.userAgent.slice(0, 150)}` }),
          keepalive: true,
        }).catch(() => {});
      };
      const onStart = () => {
        clearTimeout(timer);
        if (v.paused) return;
        const id = ++run;
        const t0 = performance.now();
        let ahead = 0;
        for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.1) ahead = Math.max(ahead, v.buffered.end(i) - v.currentTime);
        const info = `from t=${v.currentTime.toFixed(2)} ready=${v.readyState} buffered ${ahead.toFixed(1)}s idle ${pausedAt ? Math.round((t0 - pausedAt) / 1000) + "s" : "never paused"} ${document.visibilityState}`;
        holdSound.current = true;
        apply();
        let first = -1;
        const check = (_now: number, m: { mediaTime: number }) => {
          if (id !== run || !holdSound.current) return;
          if (first < 0) first = m.mediaTime;
          if (m.mediaTime > first && m.mediaTime >= v.currentTime - 0.12) {
            report(`${Math.round(performance.now() - t0)}ms`, info);
            done();
            return;
          }
          v.requestVideoFrameCallback(check);
        };
        v.requestVideoFrameCallback(check);
        timer = window.setTimeout(() => {
          if (id === run && holdSound.current) report("over 3s", info);
          done();
        }, 3000); // never keep a reel silent longer than this
      };
      // Paused: the sound stays off (no picture moving); the next start waits for the picture again.
      const onPause = () => {
        pausedAt = performance.now();
        clearTimeout(timer);
        holdSound.current = true;
        apply();
      };
      v.addEventListener("play", onStart);
      v.addEventListener("pause", onPause);
      if (!v.paused) onStart(); // already started before this ran (the first reel autoplays)
      return () => {
        v.removeEventListener("play", onStart);
        v.removeEventListener("pause", onPause);
        clearTimeout(timer);
        holdSound.current = false;
        delete (v as unknown as Record<string, unknown>).muted;
        real.set!.call(v, wanted);
      };
    }
    // Android (as before): the sound waits for the first picture the first time a reel plays.
    const onPlay = () => {
      if (pictureUp || wantMuted.current || holdSound.current) return;
      holdSound.current = true;
      v.muted = true;
      v.requestVideoFrameCallback(() => {
        pictureUp = true;
        release();
      });
      timer = window.setTimeout(release, 2000); // never keep a reel silent if a frame isn't reported
    };
    const onEmptied = () => {
      pictureUp = false;
      release();
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("emptied", onEmptied);
    return () => {
      v.removeEventListener("play", onPlay);
      v.removeEventListener("emptied", onEmptied);
      release();
    };
  }, [element]);

  useEffect(() => {
    if (element) element.preload = (preload ?? "metadata") as HTMLVideoElement["preload"];
  }, [element, preload]);

  useEffect(() => {
    const v = video();
    if (!v) return;
    const isHls = /\.m3u8(\?|$)/.test(src);
    // The app's own video engine (app builds with the ReelPlayer plugin): the <video> is a stand-in.
    if (nativeReels()) return nativize(v, src, preload === "auto");
    if (!isHls || playsHlsNatively(v)) {
      // The page's early <video>, or one set aside / loaded in advance, may already hold this
      // video: don't restart it.
      const want = playableSrc(src, reportedDownlink());
      if (!v.getAttribute("src") || !sameVideo(v.src, new URL(want, location.href).href)) v.src = want;
      // Switched here from hls.js after coming back to numnum: continue where it was.
      const resume = resumeRef.current;
      resumeRef.current = null;
      if (resume) {
        // From the start, not where it was: on the iPhone (Dec 27) a jump into a reel Safari's player
        // had just opened left it loading for 10 s+, while starting at 0 plays at once.
        const go = () => {
          if (resume.play) void v.play().catch(() => {});
        };
        if (v.readyState >= 1) go();
        else v.addEventListener("loadedmetadata", go, { once: true });
      }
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
      const iphone = v.canPlayType("application/vnd.apple.mpegurl") !== "" && !chromiumComputer();
      // A computer (not a phone or tablet, not the apps).
      const computer = !iphone && chromiumComputer();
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
        if ((iphone || computer) && d.details === HlsLib.ErrorDetails.BUFFER_STALLED_ERROR && hls.loadLevel !== -1) hls.loadLevel = -1;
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
        // Computers: start at 720p and stay there for the whole reel, as the reels made at 720p first
        // already do. Starting at 480p then switching up froze the picture on Windows (Chrome and Edge)
        // for the whole first 2-second piece while the sound ran (Dec 29, measured on the owner's
        // computer: 2.1 s on every such reel, 0.13 s on the 720p-first reel). It steps down only if
        // the line really can't keep up (the stall rule above).
        if (computer && !saveData) {
          const top = levels.filter((l) => l.h <= 720).sort((a, b) => b.h - a.h)[0];
          if (top) {
            hls.startLevel = top.i;
            hls.loadLevel = top.i;
            return;
          }
        }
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
    let wasPlaying = false;
    const off = onAppLeaveReturn(
      () => {
        window.clearTimeout(check);
        const v = video();
        wasPlaying = !!v && !v.paused;
      },
      () => {
        const v = video();
        const hls = hlsRef.current;
        if (!v || !hls) return;
        // Always start the player again where it was: after the app was away, the iPhone may have
        // shut down its video pipeline while the video still reports that it's fine (Dec 27).
        resumeRef.current = { at: v.currentTime, play: wasPlaying };
        setRevive((n) => n + 1);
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
    if (!eager) return;
    hlsRef.current?.startLoad();
    const v = video();
    if (v) nativePreload(v);
  }, [eager]); // eslint-disable-line react-hooks/exhaustive-deps

  if (element) return <div ref={hostRef} className="absolute inset-0" />;
  return <video ref={ownRef} preload={preload} {...rest} />;
});
