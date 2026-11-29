// The app tells the server how long each reel was really watched, a few reels at a time: one small
// request every few seconds while scrolling, and the rest sent (sendBeacon) as the app goes to the
// background. The feed learns from it: what people watch through and what they swipe straight past.

type Item = { reelId: string; watchMs: number };
const queue: Item[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let hooked = false;
const URL_ = "/api/reels/watch";
const EVERY_MS = 6000;
const MAX = 20;

function send(beacon: boolean) {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!queue.length) return;
  const body = JSON.stringify({ items: queue.splice(0, MAX) });
  try {
    if (beacon && navigator.sendBeacon?.(URL_, body)) return;
    void fetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    /* reporting is best effort */
  }
  if (queue.length) send(beacon);
}

export function reportWatch(reelId: string, watchMs: number) {
  if (typeof window === "undefined" || !reelId || !(watchMs > 0)) return;
  if (!hooked) {
    hooked = true;
    const flush = () => send(true);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());
  }
  queue.push({ reelId, watchMs: Math.round(watchMs) });
  if (queue.length >= MAX) send(false);
  else if (!timer) timer = setTimeout(() => send(false), EVERY_MS);
}
