// When reels stop playing on a real phone: what the phone saw (sent to /api/reel-timing, no personal
// data), and a last resort that reloads the feed once if reels stay dead.
//
// Dec 27: after coming back from another app, the iPhone app's reels stayed dead, even new ones,
// and nothing in a test browser reproduced it. These reports show why on the real phone.

let lastPlayError = "";
let lastReturnAt = 0;
let deadInARow = 0;
let lastDead: HTMLVideoElement | null = null;

export function notePlayError(name: string) {
  lastPlayError = name.slice(0, 30);
}

export function noteReturn() {
  lastReturnAt = Date.now();
}

/** Back in numnum from another app less than a minute ago. */
export function recentReturn() {
  return lastReturnAt > 0 && Date.now() - lastReturnAt < 60_000;
}

/** A reel that's on screen started playing: reels are alive. */
export function noteStarted() {
  deadInARow = 0;
  lastDead = null;
}

function state(v: HTMLVideoElement | null) {
  if (!v) return null;
  let ahead = 0;
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5) ahead = Math.max(ahead, v.buffered.end(i) - v.currentTime);
  const src = v.currentSrc || v.src || "";
  return {
    paused: v.paused,
    rs: v.readyState,
    ns: v.networkState,
    err: v.error?.code ?? 0,
    t: Math.min(36_000, +v.currentTime.toFixed(2)),
    ahead: Math.min(600, +ahead.toFixed(1)),
    src: src.startsWith("blob:") ? "mse" : src ? "file" : "none",
    muted: v.muted,
  };
}

export function reportReels(kind: "return" | "stuck", how: string, v: HTMLVideoElement | null, extra: Record<string, unknown> = {}) {
  const body = JSON.stringify({
    kind,
    how: how.slice(0, 30),
    sinceReturnMs: lastReturnAt ? Math.min(600_000, Date.now() - lastReturnAt) : null,
    playError: lastPlayError,
    hidden: document.visibilityState === "hidden",
    video: state(v),
    videos: Math.min(50, document.querySelectorAll("video").length),
    ...extra,
  });
  void fetch("/api/reel-timing", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
}

/**
 * The reel on screen should play but hasn't moved for 6 s. Report it; if it's right after coming
 * back to numnum, or the second dead reel in a row, reload the feed once (at most every 2 minutes):
 * a fresh start plays reels, a dead player doesn't.
 */
export function reelStuck(v: HTMLVideoElement | null) {
  // Counted per reel: one reel waiting long on a slow line is not "reels are dead".
  if (v !== lastDead) deadInARow++;
  lastDead = v;
  const afterReturn = lastReturnAt > 0 && Date.now() - lastReturnAt < 60_000;
  const reload = afterReturn || deadInARow >= 2;
  let last = 0;
  try {
    last = Number(sessionStorage.getItem("nn_reel_reload") || 0);
  } catch {}
  const allowed = reload && Date.now() - last > 120_000;
  reportReels("stuck", afterReturn ? "after-return" : `dead-${deadInARow}`, v, { reload: allowed });
  if (!allowed) return;
  try {
    sessionStorage.setItem("nn_reel_reload", String(Date.now()));
  } catch {}
  window.setTimeout(() => window.location.reload(), 300); // let the report leave first
}
