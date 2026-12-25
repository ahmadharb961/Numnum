"use client";

import { useRef, useState } from "react";
import type Hls from "hls.js";

export type TestReel = { id: string; name: string; hls: string; mp4: string; r2?: string; r2low?: string; r2hls?: string; poster: string | null };
type Mode = "today" | "new" | "r2" | "r2low" | "hls";
type Result = { startMs: number | null; freezes: number; frozenMs: number; quality?: number };
type Player = { reel: TestReel; v: HTMLVideoElement; hls: Hls | null; warmed: boolean };

const WATCH_SEC = 8; // seconds watched before "swiping" to the next reel
const START_LIMIT_MS = 20_000; // counted as "didn't start" after this
const WALL_LIMIT_MS = 35_000; // one reel never takes longer than this
const TICK_MS = 250;
const FREEZE_MIN_MS = 500; // a stop shorter than this isn't counted as a freeze

const LABEL: Record<Mode, string> = { today: "Cloudflare Stream", new: "Light · numnum.me", r2: "R2 720p · v.oviff.com", r2low: "R2 480p · v.oviff.com", hls: "Auto quality · v.oviff.com" };

/**
 * How each way starts and loads ahead:
 * - Today (the app now): starts around 480p; the next reel loads at once, the one after as soon as
 *   the next has its first seconds; the reel you left stays loaded.
 * - New: same start; only the next reel loads, once the reel on screen is playing with a couple
 *   of seconds ready; reels you've left stop loading.
 */
const START_HINT = 1.5;
const START_MAX_HEIGHT = 540;

const sec = (ms: number | null) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)} s`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nativeHls = () => !!document.createElement("video").canPlayType("application/vnd.apple.mpegurl");

async function makePlayer(reel: TestReel, mode: Mode, onScreen: boolean): Promise<Player> {
  const v = document.createElement("video");
  v.muted = true;
  v.defaultMuted = true;
  v.playsInline = true;
  v.setAttribute("playsinline", "");
  v.preload = "auto";
  v.className = "h-full w-full object-cover";
  if (!onScreen) v.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
  if (reel.poster) v.poster = reel.poster;
  let hls: Hls | null = null;
  if (mode === "hls") {
    // Adaptive quality (360/480/720p, 2-second pieces) from R2: the phone picks by its measured speed.
    if (nativeHls()) v.src = reel.r2hls!;
    else {
      const { default: HlsLib } = await import("hls.js");
      hls = new HlsLib({ maxBufferLength: onScreen ? 12 : 4, maxMaxBufferLength: 30, startLevel: 0, capLevelToPlayerSize: false });
      hls.loadSource(reel.r2hls!);
      hls.attachMedia(v);
    }
  } else if (mode !== "today") {
    // A ready-to-play MP4 file: from numnum.me (new) or Cloudflare R2 at v.oviff.com (720p or 480p).
    v.src = mode === "new" ? reel.mp4 : mode === "r2" ? reel.r2! : reel.r2low!;
  } else if (nativeHls()) {
    v.src = `${reel.hls}?clientBandwidthHint=${START_HINT}`;
  } else {
    const { default: HlsLib } = await import("hls.js");
    hls = new HlsLib({ maxBufferLength: onScreen ? 12 : 4, maxMaxBufferLength: 30, startFragPrefetch: true, capLevelToPlayerSize: false });
    hls.on(HlsLib.Events.MANIFEST_PARSED, (_e, d) => {
      const best = d.levels
        .map((l, i) => ({ h: Math.min(l.width || 0, l.height || 0), i }))
        .filter((l) => l.h && l.h <= START_MAX_HEIGHT)
        .sort((a, b) => b.h - a.h)[0];
      if (best && hls) hls.startLevel = best.i;
    });
    hls.loadSource(reel.hls);
    hls.attachMedia(v);
  }
  return { reel, v, hls, warmed: false };
}

/** Loads a reel's first seconds without showing it (the iPhone only loads a video that has played). */
function warm(p: Player) {
  if (p.warmed) return;
  p.warmed = true;
  document.body.appendChild(p.v);
  if (p.hls) return; // hls.js loads on its own
  const back = () => {
    p.v.removeEventListener("timeupdate", back);
    if (p.v.parentElement === document.body) {
      p.v.pause();
      try {
        p.v.currentTime = 0;
      } catch {}
    }
  };
  p.v.addEventListener("timeupdate", back);
  p.v.play().catch(() => {});
}

function destroy(p: Player | undefined) {
  if (!p) return;
  p.hls?.destroy();
  p.v.pause();
  p.v.removeAttribute("src");
  p.v.load();
  p.v.remove();
}

/** Plays the reels one after another like the feed, swiping every few seconds. */
async function runFeed(box: HTMLDivElement, reels: TestReel[], mode: Mode, onResult: (id: string, r: Result) => void, onNow: (s: string) => void) {
  const players = new Map<number, Player>();
  const get = async (i: number, onScreen: boolean) => {
    let p = players.get(i);
    if (!p && reels[i]) {
      p = await makePlayer(reels[i], mode, onScreen);
      players.set(i, p);
    }
    return p;
  };
  try {
    for (let i = 0; i < reels.length; i++) {
      onNow(`${LABEL[mode]} — ${reels[i].name}`);
      // The swipe: what's left behind stops (New) or stays loaded (Today: only the reel just left).
      for (const [j, p] of players) {
        if (j < i - 1) {
          destroy(p);
          players.delete(j);
        } else if (j < i) p.v.pause();
      }
      const p = (await get(i, true))!;
      if (p.hls) p.hls.config.maxBufferLength = 12;
      p.v.removeAttribute("style");
      box.replaceChildren(p.v);
      try {
        if (p.v.currentTime > 0) p.v.currentTime = 0;
      } catch {}
      const t0 = performance.now();
      p.v.play().catch(() => {});

      let startMs: number | null = null;
      let startAt = 0;
      let last = 0;
      let stuckSince: number | null = null;
      let freezes = 0;
      let frozenMs = 0;
      for (;;) {
        await sleep(TICK_MS);
        const now = performance.now();
        // Loading ahead.
        {
          if (now - t0 > 250) {
            const next = await get(i + 1, false);
            if (next) warm(next);
            if (next && (next.v.readyState >= 3 || next.v.buffered.length > 0)) {
              const after = await get(i + 2, false);
              if (after) warm(after);
            }
          }
        }
        if (startMs == null) {
          if (p.v.currentTime > 0.1) {
            startMs = now - t0;
            startAt = p.v.currentTime;
            last = p.v.currentTime;
          } else if (now - t0 > START_LIMIT_MS) break;
          else if (p.v.paused) p.v.play().catch(() => {});
          continue;
        }
        if (p.v.ended || p.v.currentTime - startAt >= WATCH_SEC || now - t0 > WALL_LIMIT_MS) break;
        if (p.v.currentTime > last + 0.01) {
          if (stuckSince != null && now - stuckSince >= FREEZE_MIN_MS) {
            freezes++;
            frozenMs += now - stuckSince;
          }
          stuckSince = null;
          last = p.v.currentTime;
        } else {
          stuckSince ??= now - TICK_MS;
          if (p.v.paused) p.v.play().catch(() => {});
        }
      }
      if (stuckSince != null && performance.now() - stuckSince >= FREEZE_MIN_MS) {
        freezes++;
        frozenMs += performance.now() - stuckSince;
      }
      onResult(reels[i].id, { startMs, freezes, frozenMs, quality: Math.min(p.v.videoWidth, p.v.videoHeight) || undefined });
    }
  } finally {
    for (const p of players.values()) destroy(p);
    box.replaceChildren();
  }
}

type Dl = { label: string; status: string; colo: string; ttfbMs: number; totalMs: number; mb: number; mbps: number; error?: string };

/** Downloads one file in full and reads where it came from (needs CF-Cache-Status / CF-Ray exposed by CORS). */
async function download(label: string, url: string): Promise<Dl> {
  const t0 = performance.now();
  try {
    // Same address as the player uses (a query string would be a different file to Cloudflare's cache).
    const res = await fetch(url, { cache: "no-store" });
    const ttfbMs = performance.now() - t0;
    const buf = await res.arrayBuffer();
    const totalMs = performance.now() - t0;
    const mb = buf.byteLength / 1e6;
    const ray = res.headers.get("cf-ray") ?? "";
    return { label, status: res.headers.get("cf-cache-status") ?? (res.ok ? "?" : `HTTP ${res.status}`), colo: ray.split("-")[1] ?? "?", ttfbMs, totalMs, mb, mbps: (mb * 8) / (totalMs / 1000) };
  } catch (e) {
    return { label, status: "failed", colo: "?", ttfbMs: 0, totalMs: performance.now() - t0, mb: 0, mbps: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

function connectionLabel() {
  const c = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; type?: string } }).connection;
  if (!c) return null;
  return [c.type, c.effectiveType, c.downlink != null ? `~${c.downlink} Mbps` : null].filter(Boolean).join(" · ");
}

export function ReelPlaybackTest({ reels }: { reels: TestReel[] }) {
  const modes: Mode[] = reels.length && reels.every((r) => r.r2hls) ? ["hls", "r2low", "r2"] : reels.length && reels.every((r) => r.r2 && r.r2low) ? ["r2low", "r2", "new", "today"] : ["new", "today"];
  const box = useRef<HTMLDivElement>(null);
  const [running, setRunning] = useState(false);
  const [now, setNow] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Partial<Record<Mode, Result>>>>({});
  const [conn, setConn] = useState<string | null>(null);
  const [dls, setDls] = useState<Dl[]>([]);
  const [dlRunning, setDlRunning] = useState(false);

  async function runDownloads() {
    if (dlRunning || running) return;
    setDlRunning(true);
    setDls([]);
    for (const r of reels) {
      const short = r.name.split(" · ")[0].slice(0, 18);
      for (const [q, url] of [["480p", r.r2low], ["720p", r.r2]] as const) {
        if (!url) continue;
        const d = await download(`${short} ${q}`, url);
        setDls((prev) => [...prev, d]);
      }
    }
    setDlRunning(false);
  }

  async function run() {
    if (!box.current || running) return;
    setRunning(true);
    setResults({});
    setConn(connectionLabel());
    // New goes first: the second way gets reels the first one already brought close, so this
    // order can only favour Today.
    for (const mode of modes) {
      await runFeed(box.current, reels, mode, (id, r) => setResults((prev) => ({ ...prev, [id]: { ...prev[id], [mode]: r } })), setNow);
      await sleep(1000);
    }
    setNow(null);
    setRunning(false);
  }

  const summary = (m: Mode) => {
    const rs = reels.map((r) => results[r.id]?.[m]).filter((r): r is Result => !!r);
    const started = rs.filter((r) => r.startMs != null);
    // The first reel is opened cold in both ways; the rest show what a swipe feels like.
    const swipes = started.slice(1);
    return {
      failed: rs.length - started.length,
      first: started[0]?.startMs ?? null,
      avgSwipe: swipes.length ? swipes.reduce((a, r) => a + r.startMs!, 0) / swipes.length : null,
      freezes: rs.reduce((a, r) => a + r.freezes, 0),
      frozenMs: rs.reduce((a, r) => a + r.frozenMs, 0),
    };
  };
  const done = !running && Object.keys(results).length > 0;

  if (!reels.length) return <p className="mt-6 rounded-2xl bg-white p-4 text-sm">No reels to test yet. Reload this page in a few minutes.</p>;

  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm text-black/70">
        Plays {reels.length} reels like the feed, {WATCH_SEC} seconds each then a swipe, muted: one way after the other ({modes.map((m) => LABEL[m]).join(", ")}). Takes about 2–3 minutes. Keep the screen on and this page open.
      </p>
      <button type="button" onClick={run} disabled={running} className="w-full rounded-full bg-brand-500 px-5 py-3 font-semibold text-white disabled:opacity-50">
        {running ? "Testing…" : done ? "Run again" : "Start the test"}
      </button>
      <div className="relative mx-auto aspect-[9/16] w-40 overflow-hidden rounded-2xl bg-black">
        <div ref={box} className="h-full w-full" />
        {now && <p className="absolute inset-x-0 bottom-0 bg-black/60 p-1.5 text-center text-[11px] leading-tight text-white">{now}</p>}
      </div>

      {done && (
        <div className="grid grid-cols-2 gap-3">
          {modes.map((m) => {
            const s = summary(m);
            return (
              <div key={m} className="rounded-2xl bg-white p-3 text-sm">
                <p className="font-semibold">{LABEL[m]}</p>
                <p className="mt-1">First reel: <b>{sec(s.first)}</b></p>
                <p>After a swipe: <b>{sec(s.avgSwipe)}</b></p>
                <p>Freezes: <b>{s.freezes}</b> ({sec(s.frozenMs)} frozen)</p>
                {m === "hls" && <p>Quality picked: <b>{reels.map((r) => results[r.id]?.hls?.quality).filter(Boolean).map((q) => `${q}p`).join(", ") || "—"}</b></p>}
                {s.failed > 0 && <p className="text-red-600">Didn&apos;t start: {s.failed}</p>}
              </div>
            );
          })}
        </div>
      )}

      {Object.keys(results).length > 0 && (
        <table className="w-full table-fixed rounded-2xl bg-white text-xs">
          <thead>
            <tr className="text-left text-black/60">
              <th className="w-[28%] p-2">Reel</th>
              {modes.map((m) => (
                <th key={m} className="p-2">{LABEL[m]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {reels.map((r) => (
              <tr key={r.id} className="border-t border-black/5 align-top">
                <td className="truncate p-2">{r.name}</td>
                {modes.map((m) => {
                  const x = results[r.id]?.[m];
                  return (
                    <td key={m} className="p-2">
                      {!x ? "…" : x.startMs == null ? <span className="text-red-600">didn&apos;t start</span> : `${sec(x.startMs)} / ${x.freezes ? `${x.freezes}× ${sec(x.frozenMs)}` : "0"}`}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {modes.includes("r2") && (
        <div className="space-y-2 rounded-2xl bg-white p-3 text-xs">
          <p className="text-sm font-semibold">Download check (R2 · v.oviff.com)</p>
          <p className="text-black/60">Downloads each R2 file once and shows whether Cloudflare Beirut already had it (HIT) or fetched it from storage (MISS).</p>
          <button type="button" onClick={runDownloads} disabled={dlRunning || running} className="w-full rounded-full bg-ink px-4 py-2 font-semibold text-white disabled:opacity-50">
            {dlRunning ? "Checking…" : dls.length ? "Check again" : "Check downloads"}
          </button>
          {dls.length > 0 && (
            <table className="w-full table-fixed">
              <thead>
                <tr className="text-left text-black/60">
                  <th className="w-[34%] p-1">File</th>
                  <th className="p-1">Cache</th>
                  <th className="p-1">From</th>
                  <th className="p-1">1st byte</th>
                  <th className="p-1">Full</th>
                  <th className="p-1">Speed</th>
                </tr>
              </thead>
              <tbody>
                {dls.map((d, i) => (
                  <tr key={i} className="border-t border-black/5">
                    <td className="truncate p-1">{d.label}</td>
                    <td className={`p-1 font-semibold ${d.status === "HIT" ? "text-green-700" : "text-red-600"}`}>{d.status}</td>
                    <td className="p-1">{d.colo}</td>
                    <td className="p-1">{sec(d.ttfbMs)}</td>
                    <td className="p-1">{sec(d.totalMs)}</td>
                    <td className="p-1">{d.error ? "—" : `${d.mbps.toFixed(1)} Mbps`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {done && <p className="text-xs text-black/60">{conn ? `Connection: ${conn}. ` : ""}Take a screenshot of this and send it.</p>}
    </div>
  );
}
