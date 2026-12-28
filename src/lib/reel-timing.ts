"use client";

import { useEffect } from "react";
import { isNativeVideo } from "./native-reels";
import { playsHlsNatively } from "./video-src";

// Silent timing of the reel on screen, to see how reels really play on people's phones: how long
// until the picture moved, how often and how long it froze, the quality it played at and whether
// it had loaded in advance. Nothing on screen changes. One small report per reel, when it leaves
// the screen (or the app goes to the background).

type Timing = {
  reelId: string;
  /** What the reel had when it came on screen: the browser's readiness (0–4) and seconds loaded. */
  readyAtSwipe: number;
  aheadAtSwipe: number;
  /** Time until the picture moved; null if it never did while on screen. */
  startMs: number | null;
  waitedMs: number;
  freezes: number;
  frozenMs: number;
  watchedSec: number;
  /** Quality played (the shorter side: 720, 480…). */
  quality: number;
  /** Other reels holding a video in the page at that moment (loading in the background). */
  others: number;
  nativeHls: boolean;
  /** "app": the app's own video engine (AVPlayer / ExoPlayer), else the web page's player. */
  engine: "app" | "web";
  conn: string | null;
};

const TICK_MS = 250;
const FREEZE_MIN_MS = 500;

function aheadSec(v: HTMLVideoElement) {
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) >= v.currentTime) return Math.round((v.buffered.end(i) - v.currentTime) * 10) / 10;
  }
  return 0;
}

function connection() {
  const c = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; type?: string } }).connection;
  if (!c) return null;
  return [c.type, c.effectiveType, c.downlink != null ? `${c.downlink}Mbps` : null].filter(Boolean).join(" ").slice(0, 60) || null;
}

function send(t: Timing) {
  const body = JSON.stringify(t);
  try {
    if (navigator.sendBeacon?.("/api/reel-timing", new Blob([body], { type: "application/json" }))) return;
    void fetch("/api/reel-timing", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    /* best effort */
  }
}

/** Times the reel while it's the one on screen. */
export function useReelTiming(active: boolean, v: HTMLVideoElement | null, reelId: string) {
  useEffect(() => {
    if (!active || !v) return;
    const t0 = performance.now();
    const firstTime = v.currentTime;
    const t: Timing = {
      reelId,
      readyAtSwipe: v.readyState,
      aheadAtSwipe: aheadSec(v),
      startMs: null,
      waitedMs: 0,
      freezes: 0,
      frozenMs: 0,
      watchedSec: 0,
      quality: 0,
      others: [...document.querySelectorAll("video")].filter((o) => o !== v && o.currentSrc).length,
      nativeHls: playsHlsNatively(v), // false: hls.js (Android, and iPhones on iOS 17.1+)
      engine: isNativeVideo(v) ? "app" : "web",
      conn: connection(),
    };
    let last = v.currentTime;
    let stuckSince: number | null = null;
    let sent = false;
    const endFreeze = (now: number) => {
      if (stuckSince != null && now - stuckSince >= FREEZE_MIN_MS) {
        t.freezes++;
        t.frozenMs += now - stuckSince;
      }
      stuckSince = null;
    };
    const finish = () => {
      if (sent) return;
      sent = true;
      const now = performance.now();
      endFreeze(now);
      t.waitedMs = Math.round(t.startMs ?? now - t0);
      t.frozenMs = Math.round(t.frozenMs);
      t.startMs = t.startMs == null ? null : Math.round(t.startMs);
      t.watchedSec = Math.round(t.watchedSec * 10) / 10;
      if (now - t0 >= 1000) send(t); // a reel swiped straight past tells nothing
    };
    const tick = window.setInterval(() => {
      const now = performance.now();
      if (document.visibilityState !== "visible") {
        stuckSince = null;
        return;
      }
      if (v.videoWidth) t.quality = Math.max(t.quality, Math.min(v.videoWidth, v.videoHeight));
      if (t.startMs == null) {
        if (Math.abs(v.currentTime - firstTime) > 0.05) {
          t.startMs = now - t0;
          last = v.currentTime;
        }
        return;
      }
      if (v.paused || v.ended) {
        // Paused by the person (tap): not a freeze.
        stuckSince = null;
        last = v.currentTime;
        return;
      }
      if (v.currentTime !== last) {
        endFreeze(now);
        if (v.currentTime > last) t.watchedSec += v.currentTime - last;
        last = v.currentTime;
      } else stuckSince ??= now - TICK_MS;
    }, TICK_MS);
    const hidden = () => document.visibilityState === "hidden" && finish();
    window.addEventListener("pagehide", finish);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("pagehide", finish);
      document.removeEventListener("visibilitychange", hidden);
      finish();
    };
  }, [active, v, reelId]);
}
