"use client";

import { useRef, useState } from "react";
import type Hls from "hls.js";

export type TestReel = { id: string; name: string; hls: string; mp4: string; poster: string | null };
type Method = "hls" | "mp4";
type Result = { startMs: number | null; freezes: number; frozenMs: number };

const WATCH_SEC = 10; // seconds of video watched per test
const START_LIMIT_MS = 20_000; // counted as "didn't start" after this
const WALL_LIMIT_MS = 40_000; // a test never runs longer than this
const TICK_MS = 250;
const FREEZE_MIN_MS = 500; // a stop shorter than this isn't counted as a freeze

const LABEL: Record<Method, string> = { hls: "Today (pieces)", mp4: "Single file" };

const sec = (ms: number | null) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)} s`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Plays one reel one way and measures how long it took to start and how long it froze. */
async function measure(box: HTMLDivElement, reel: TestReel, method: Method): Promise<Result> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  if (reel.poster) v.poster = reel.poster;
  v.className = "h-full w-full object-cover";
  box.replaceChildren(v);
  let hls: Hls | null = null;
  try {
    const native = v.canPlayType("application/vnd.apple.mpegurl");
    const t0 = performance.now();
    if (method === "mp4" || native) {
      v.src = method === "mp4" ? reel.mp4 : reel.hls;
    } else {
      const { default: HlsLib } = await import("hls.js");
      hls = new HlsLib({ maxBufferLength: 12, maxMaxBufferLength: 30, startFragPrefetch: true, capLevelToPlayerSize: false });
      // Starts at about 540p, like the app.
      hls.on(HlsLib.Events.MANIFEST_PARSED, (_e, d) => {
        const levels = d.levels.map((l, i) => ({ h: Math.min(l.width || 0, l.height || 0), i })).filter((l) => l.h && l.h <= 540);
        const best = levels.sort((a, b) => b.h - a.h)[0];
        if (best && hls) hls.startLevel = best.i;
      });
      hls.loadSource(reel.hls);
      hls.attachMedia(v);
    }
    v.play().catch(() => {});

    let startMs: number | null = null;
    let startAt = 0;
    let last = 0;
    let stuckSince: number | null = null;
    let freezes = 0;
    let frozenMs = 0;
    for (;;) {
      await sleep(TICK_MS);
      const now = performance.now();
      if (startMs == null) {
        if (v.currentTime > 0.1) {
          startMs = now - t0;
          startAt = v.currentTime;
          last = v.currentTime;
        } else if (now - t0 > START_LIMIT_MS) break;
        else if (v.paused) v.play().catch(() => {});
        continue;
      }
      if (v.ended || v.currentTime - startAt >= WATCH_SEC || now - t0 > WALL_LIMIT_MS) break;
      if (v.currentTime > last + 0.01) {
        if (stuckSince != null && now - stuckSince >= FREEZE_MIN_MS) {
          freezes++;
          frozenMs += now - stuckSince;
        }
        stuckSince = null;
        last = v.currentTime;
      } else {
        stuckSince ??= now - TICK_MS;
        if (v.paused) v.play().catch(() => {});
      }
    }
    // Still frozen when the test ended.
    if (stuckSince != null && performance.now() - stuckSince >= FREEZE_MIN_MS) {
      freezes++;
      frozenMs += performance.now() - stuckSince;
    }
    return { startMs, freezes, frozenMs };
  } finally {
    hls?.destroy();
    v.pause();
    v.removeAttribute("src");
    v.load();
    box.replaceChildren();
  }
}

function connectionLabel() {
  const c = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; type?: string } }).connection;
  if (!c) return null;
  return [c.type, c.effectiveType, c.downlink != null ? `~${c.downlink} Mbps` : null].filter(Boolean).join(" · ");
}

export function ReelPlaybackTest({ reels }: { reels: TestReel[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [running, setRunning] = useState(false);
  const [now, setNow] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Partial<Record<Method, Result>>>>({});
  const [conn, setConn] = useState<string | null>(null);

  async function run() {
    if (!box.current || running) return;
    setRunning(true);
    setResults({});
    setConn(connectionLabel());
    for (const [i, reel] of reels.entries()) {
      // Alternates which way goes first, so neither always gets the head start.
      const order: Method[] = i % 2 === 0 ? ["hls", "mp4"] : ["mp4", "hls"];
      for (const m of order) {
        setNow(`${reel.name} — ${LABEL[m]}`);
        const r = await measure(box.current, reel, m);
        setResults((prev) => ({ ...prev, [reel.id]: { ...prev[reel.id], [m]: r } }));
        await sleep(500);
      }
    }
    setNow(null);
    setRunning(false);
  }

  const summary = (m: Method) => {
    const rs = reels.map((r) => results[r.id]?.[m]).filter((r): r is Result => !!r);
    const started = rs.filter((r) => r.startMs != null);
    return {
      n: rs.length,
      failed: rs.length - started.length,
      avgStart: started.length ? started.reduce((a, r) => a + r.startMs!, 0) / started.length : null,
      freezes: rs.reduce((a, r) => a + r.freezes, 0),
      frozenMs: rs.reduce((a, r) => a + r.frozenMs, 0),
    };
  };
  const done = !running && Object.keys(results).length > 0;

  if (!reels.length) return <p className="mt-6 rounded-2xl bg-white p-4 text-sm">No single-file copies are ready yet. Cloudflare is preparing them: reload this page in a few minutes.</p>;

  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm text-black/70">
        Plays the {reels.length} newest reels twice each: the way the app plays them today, and as one file. Each plays {WATCH_SEC} seconds, muted. Takes about 3 minutes. Keep the screen on and this page open.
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
          {(["hls", "mp4"] as Method[]).map((m) => {
            const s = summary(m);
            return (
              <div key={m} className="rounded-2xl bg-white p-3 text-sm">
                <p className="font-semibold">{LABEL[m]}</p>
                <p className="mt-1">Average start: <b>{sec(s.avgStart)}</b></p>
                <p>Freezes: <b>{s.freezes}</b> ({sec(s.frozenMs)} frozen)</p>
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
              <th className="w-[40%] p-2">Reel</th>
              <th className="p-2">Today: start / frozen</th>
              <th className="p-2">Single file: start / frozen</th>
            </tr>
          </thead>
          <tbody>
            {reels.map((r) => (
              <tr key={r.id} className="border-t border-black/5 align-top">
                <td className="truncate p-2">{r.name}</td>
                {(["hls", "mp4"] as Method[]).map((m) => {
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

      {done && (
        <p className="text-xs text-black/60">
          {conn ? `Connection: ${conn}. ` : ""}Take a screenshot of this and send it. The first run counts most: a second run is faster for both, because the videos are now stored nearby.
        </p>
      )}
    </div>
  );
}
