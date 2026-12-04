// Reels kept on the phone for the next time the app opens (as TikTok and Instagram do): while the
// person watches, a couple of upcoming reels are quietly downloaded (one small MP4 file each) and
// stored on the phone. The next time numnum opens, the server puts one of them first (it knows
// which, from a small cookie) and the page plays it straight from the phone: no download at all, so
// the first reel starts at once even on a weak connection.

export const WARM_CACHE = "nn-warm-v1";
export const WARM_COOKIE = "nn_warm";
const META = "nn_warm_meta";
const MAX_AGE_MS = 3 * 86_400_000;
/** Where a kept reel lives in the phone's cache (never a real address). */
export const warmKey = (id: string) => `/__warm/${id}`;

type Entry = { id: string; at: number };

function readMeta(): Entry[] {
  try {
    const list = JSON.parse(localStorage.getItem(META) || "[]") as Entry[];
    return Array.isArray(list) ? list.filter((e) => e && typeof e.id === "string" && Date.now() - e.at < MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}

function writeMeta(list: Entry[]) {
  try {
    localStorage.setItem(META, JSON.stringify(list));
  } catch {
    // storage unavailable: nothing is kept
  }
  const ids = list.map((e) => e.id).join(".");
  document.cookie = ids ? `${WARM_COOKIE}=${ids}; Max-Age=${MAX_AGE_MS / 1000}; Path=/; SameSite=Lax; Secure` : `${WARM_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax; Secure`;
}

const hasCache = () => typeof caches !== "undefined";

/** Drops a kept reel (it was shown, so the next open gets another one). */
export async function forgetWarm(id: string) {
  writeMeta(readMeta().filter((e) => e.id !== id));
  if (hasCache()) await caches.open(WARM_CACHE).then((c) => c.delete(warmKey(id))).catch(() => {});
}

let saving = false;

/**
 * Keeps up to `count` of these upcoming reels on the phone (skips ones already kept). One at a
 * time, at low priority, so it never slows the reel being watched. Safe to call often.
 */
export async function keepUpcoming(candidates: { id: string; mp4Url?: string | null }[], count: number) {
  if (saving || !hasCache() || count <= 0) return;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return;
  saving = true;
  try {
    const cache = await caches.open(WARM_CACHE);
    let list = readMeta();
    // Clean up: entries over 3 days old, and cache entries no longer listed.
    for (const req of await cache.keys()) {
      const id = new URL(req.url).pathname.replace("/__warm/", "");
      if (!list.some((e) => e.id === id)) await cache.delete(req);
    }
    for (const c of candidates) {
      if (list.length >= count) break;
      if (!c.mp4Url || list.some((e) => e.id === c.id)) continue;
      try {
        const res = await fetch(c.mp4Url, { mode: "cors", credentials: "omit", priority: "low" } as RequestInit);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size < 10_000 || blob.size > 15_000_000) continue;
        await cache.put(warmKey(c.id), new Response(blob, { headers: { "content-type": "video/mp4" } }));
        list = [...readMeta().filter((e) => e.id !== c.id), { id: c.id, at: Date.now() }];
        writeMeta(list);
      } catch {
        // not kept: the next open just loads it normally
      }
    }
  } finally {
    saving = false;
  }
}

/** How many reels are kept on the phone right now. */
export const keptCount = () => readMeta().length;
