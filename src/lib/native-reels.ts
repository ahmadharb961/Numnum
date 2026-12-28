// Reels played by the phone's own video engine (AVPlayer on iPhone, ExoPlayer on Android) instead of
// the web page's <video>, inside the numnum app builds that include the "ReelPlayer" plugin.
//
// The native video is drawn BEHIND the (transparent) web page, exactly where the reel's <video>
// element is: the page keeps its buttons, captions and gestures on top, and the feed code keeps
// talking to a normal-looking <video> element. nativize() makes that element a stand-in: play(),
// pause(), currentTime, muted, buffered… go to the native player, and the native player's state
// comes back as the usual media events (playing, waiting, timeupdate…).
//
// Older app builds (without the plugin), browsers and Android/iPhone websites are unchanged.

/**
 * Where a picture goes, in CSS pixels. cx/cy: its place inside the scrolling list it's in (sent with
 * that list's place as "feed"): from build 1.1 (8) the iPhone puts the picture inside the phone's own
 * scroll view for that list, so picture and page move together. Earlier builds ignore both.
 */
type Rect = { slot: string; x: number; y: number; w: number; h: number; visible: boolean; cx?: number; cy?: number };
type Feed = { x: number; y: number; w: number; h: number; sh: number };
type NativeState = {
  slot: string;
  /** Seconds played, and the video's length (0 until known). */
  t: number;
  d: number;
  playing: boolean;
  waiting: boolean;
  /** Seconds loaded from the start (the furthest point that's ready). */
  buffered: number;
  ready: boolean;
  /** The first picture is on screen (the poster can go). */
  frame: boolean;
  /** Picture height (the quality playing: 720, 480…). */
  h: number;
  error?: string;
};
type Plugin = {
  load(o: { slot: string; url: string; muted: boolean; loop: boolean; preload: boolean }): Promise<unknown>;
  preload(o: { slot: string }): Promise<unknown>;
  play(o: { slot: string }): Promise<unknown>;
  pause(o: { slot: string }): Promise<unknown>;
  seek(o: { slot: string; t: number }): Promise<unknown>;
  setMuted(o: { slot: string; muted: boolean }): Promise<unknown>;
  setRate(o: { slot: string; rate: number }): Promise<unknown>;
  layout(o: { items: Rect[]; feed?: Feed }): Promise<unknown>;
  unload(o: { slot: string }): Promise<unknown>;
  addListener(event: "state", cb: (s: NativeState) => void): unknown;
};

const plugin = (): Plugin | null => {
  if (typeof window === "undefined") return null;
  // Android plays reels in the page: Android gives no way to put a native picture inside the page's
  // scrolling list, so a native picture always trails a swipe there, while the in-page player moves
  // with the page in the same frame. The iPhone keeps the native player, inside the list itself.
  if (/Android/i.test(navigator.userAgent)) return null;
  const cap = (window as unknown as { Capacitor?: { Plugins?: { ReelPlayer?: Plugin } } }).Capacitor;
  return cap?.Plugins?.ReelPlayer ?? null;
};

/** This app build plays reels with the phone's own video engine. */
export const nativeReels = () => !!plugin();

/** Which engine plays reels here (for the timing reports). */
export const reelEngine = () => (nativeReels() ? "native" : null);

// ── The stand-in <video> elements ───────────────────────────────────────────────────────────────

type Entry = {
  slot: string;
  v: HTMLVideoElement;
  s: NativeState;
  paused: boolean;
  muted: boolean;
  rate: number;
  shown: boolean;
  /** The elements made see-through for this picture (to undo exactly those, even once moved). */
  path: HTMLElement[];
  /** Pictures drawn under the <video> (the reel's cover photo) hidden while the native picture shows. */
  covers: HTMLElement[];
  loaded: boolean;
  ended: boolean;
};
const bySlot = new Map<string, Entry>();
const byVideo = new WeakMap<HTMLVideoElement, Entry>();
let seq = 0;
let listening = false;

const isAndroid = () => typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
const fire = (v: HTMLVideoElement, type: string) => v.dispatchEvent(new Event(type));

function onState(n: NativeState) {
  const e = bySlot.get(n.slot);
  if (!e) return;
  const was = e.s;
  e.s = n;
  const v = e.v;
  if (n.error && !was.error) return fire(v, "error");
  if (n.d > 0 && !(was.d > 0)) fire(v, "loadedmetadata");
  if (n.ready && !was.ready) {
    fire(v, "loadeddata");
    fire(v, "canplay");
    fire(v, "canplaythrough");
  }
  if (n.buffered !== was.buffered) fire(v, "progress");
  if (n.t !== was.t) fire(v, "timeupdate");
  if (n.waiting && !was.waiting) fire(v, "waiting");
  if (n.playing && (!was.playing || (was.waiting && !n.waiting))) fire(v, "playing");
  // Android only draws into a picture that's on screen, so there the picture is shown as soon as the
  // reel plays (waiting for its first frame would wait forever). iPhone reports the first frame.
  if (n.frame || (n.playing && isAndroid())) showPicture(e);
}

/** The first native picture is up: hide the <video> (its poster) and let the page show through. */
function showPicture(e: Entry) {
  if (e.shown) return;
  e.shown = true;
  e.v.style.opacity = "0";
  // The cover photo sits under the <video>; the native picture is under the whole page, so it goes.
  // (It's beside the <video> or beside the wrapper the player puts it in: look a few levels up.)
  e.covers = [];
  let level: HTMLElement | null = e.v;
  for (let depth = 0; level && depth < 3; depth++, level = level.parentElement) {
    for (let el = level.previousElementSibling; el; el = el.previousElementSibling) {
      if (el instanceof HTMLImageElement || el instanceof HTMLPictureElement) {
        (el as HTMLElement).style.visibility = "hidden";
        e.covers.push(el as HTMLElement);
      }
    }
  }
  e.path = [];
  for (let el: HTMLElement | null = e.v.parentElement; el; el = el.parentElement) {
    el.dataset.nv = String(Number(el.dataset.nv ?? 0) + 1);
    e.path.push(el);
  }
  schedule();
  if (!diagSent) {
    diagSent = true;
    setTimeout(() => sendDiag(e), 3000);
  }
}

// One report per app start: what covers the spot where the native picture should show.
let diagSent = false;
function sendDiag(e: Entry) {
  try {
    const r = e.v.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const layer = (el: Element) => {
      const cs = getComputedStyle(el);
      const tag = `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${String((el as HTMLElement).className || "").slice(0, 30)}`;
      return `${tag}[bg=${cs.backgroundColor};img=${cs.backgroundImage.slice(0, 20)};op=${cs.opacity};nv=${(el as HTMLElement).dataset?.nv ?? ""}]`;
    };
    const item = measure().items.find((i) => i.slot === e.slot);
    const diag = [
      `item=${JSON.stringify(item)}`,
      `vw=${innerWidth}x${innerHeight} dpr=${devicePixelRatio}`,
      `html=${layer(document.documentElement)}`,
      `body=${layer(document.body)}`,
      `at=${document.elementsFromPoint(x, y).slice(0, 12).map(layer).join(" | ")}`,
      `broken=${[...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.currentSrc).slice(0, 6).map((i) => i.currentSrc.slice(0, 120)).join(" ")}`,
    ].join("\n");
    void fetch("/api/reel-timing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "native", diag: diag.slice(0, 1800) }), keepalive: true });
  } catch {}
}

function hidePicture(e: Entry) {
  e.v.style.opacity = "";
  for (const el of e.covers) el.style.visibility = "";
  e.covers = [];
  if (!e.shown) return;
  e.shown = false;
  for (const el of e.path) {
    const n = Number(el.dataset.nv ?? 0) - 1;
    if (n > 0) el.dataset.nv = String(n);
    else delete el.dataset.nv;
  }
  e.path = [];
}

const ranges = (end: number) => ({
  length: end > 0 ? 1 : 0,
  start: () => 0,
  end: () => end,
});

/**
 * Makes this <video> a stand-in for a native player playing `url`. Returns the undo function.
 * `preload`: load the video now (the reel on screen and the next ones) or only when asked to play.
 */
export function nativize(v: HTMLVideoElement, url: string, preload: boolean): () => void {
  const p = plugin();
  if (!p) return () => {};
  if (!listening) {
    listening = true;
    p.addListener("state", onState);
  }
  const slot = `r${++seq}`;
  const e: Entry = {
    slot,
    v,
    s: { slot, t: 0, d: 0, playing: false, waiting: false, buffered: 0, ready: false, frame: false, h: 0 },
    paused: true,
    muted: v.muted,
    rate: 1,
    shown: false,
    path: [],
    covers: [],
    loaded: preload,
    ended: false,
  };
  bySlot.set(slot, e);
  byVideo.set(v, e);
  const ensureLoaded = () => {
    if (e.loaded) return;
    e.loaded = true;
    void p.preload({ slot }).catch(() => {});
  };
  const props: PropertyDescriptorMap = {
    currentTime: {
      configurable: true,
      get: () => e.s.t,
      set: (t: number) => {
        e.s = { ...e.s, t };
        void p.seek({ slot, t }).catch(() => {});
      },
    },
    duration: { configurable: true, get: () => (e.s.d > 0 ? e.s.d : NaN) },
    paused: { configurable: true, get: () => e.paused },
    ended: { configurable: true, get: () => e.ended },
    readyState: { configurable: true, get: () => (e.s.ready ? (e.s.buffered > e.s.t + 0.5 ? 4 : 3) : e.s.d > 0 ? 1 : 0) },
    networkState: { configurable: true, get: () => (e.loaded ? 2 : 1) },
    buffered: { configurable: true, get: () => ranges(e.s.buffered) },
    seekable: { configurable: true, get: () => ranges(e.s.d) },
    videoHeight: { configurable: true, get: () => e.s.h },
    videoWidth: { configurable: true, get: () => (e.s.h ? Math.round((e.s.h * 9) / 16) : 0) },
    error: { configurable: true, get: () => (e.s.error ? { code: 4, message: e.s.error } : null) },
    currentSrc: { configurable: true, get: () => url },
    muted: {
      configurable: true,
      get: () => e.muted,
      set: (m: boolean) => {
        if (e.muted === !!m) return;
        e.muted = !!m;
        void p.setMuted({ slot, muted: e.muted }).catch(() => {});
        fire(v, "volumechange");
      },
    },
    playbackRate: {
      configurable: true,
      get: () => e.rate,
      set: (r: number) => {
        e.rate = r;
        void p.setRate({ slot, rate: r }).catch(() => {});
        fire(v, "ratechange");
      },
    },
    play: {
      configurable: true,
      value: () => {
        ensureLoaded();
        if (e.paused) {
          e.paused = false;
          fire(v, "play");
        }
        void p.play({ slot }).catch(() => {});
        if (e.s.playing && !e.s.waiting) fire(v, "playing");
        return Promise.resolve();
      },
    },
    pause: {
      configurable: true,
      value: () => {
        if (e.paused) return;
        e.paused = true;
        void p.pause({ slot }).catch(() => {});
        fire(v, "pause");
      },
    },
    load: { configurable: true, value: () => {} },
  };
  Object.defineProperties(v, props);
  // The web <video> itself must not load anything: it only shows the poster until the first
  // native picture.
  v.removeAttribute("src");
  void p.load({ slot, url, muted: e.muted, loop: v.loop, preload }).catch(() => {});
  schedule();
  return () => {
    hidePicture(e);
    for (const k of Object.keys(props)) delete (v as unknown as Record<string, unknown>)[k];
    bySlot.delete(slot);
    byVideo.delete(v);
    void p.unload({ slot }).catch(() => {});
    schedule();
  };
}

/** The element is a stand-in for a native player (the web player must leave it alone). */
export const isNativeVideo = (v: HTMLVideoElement) => byVideo.has(v);

/** The reel was asked to load ahead (it's the next one now). */
export function nativePreload(v: HTMLVideoElement) {
  const e = byVideo.get(v);
  if (!e || e.loaded) return;
  e.loaded = true;
  void plugin()?.preload({ slot: e.slot }).catch(() => {});
}

// ── Keeping each native picture exactly under its <video> ───────────────────────────────────────
// Every animation frame while reels are on screen (swipes included), the <video> elements'
// positions are measured and sent to the app when they changed, so the native pictures move with
// the page.

let raf = 0;
let last = "";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The scrolling list an element is in (the reels feed), if any. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return null;
}
const scrollers = new WeakMap<HTMLVideoElement, HTMLElement | null>();

function measure(): { items: Rect[]; feed?: Feed } {
  let feedEl: HTMLElement | null = null;
  const items = measureItems((v) => {
    let s = scrollers.get(v);
    if (s === undefined || (s && !s.contains(v))) {
      s = scrollerOf(v);
      scrollers.set(v, s);
    }
    if (!s) return null;
    feedEl ??= s;
    return s === feedEl ? s : null;
  });
  if (!feedEl) return { items };
  const f = (feedEl as HTMLElement).getBoundingClientRect();
  return { items, feed: { x: r2(f.left + (feedEl as HTMLElement).clientLeft), y: r2(f.top + (feedEl as HTMLElement).clientTop), w: r2((feedEl as HTMLElement).clientWidth), h: r2((feedEl as HTMLElement).clientHeight), sh: (feedEl as HTMLElement).scrollHeight } };
}

function measureItems(inFeed: (v: HTMLVideoElement) => HTMLElement | null): Rect[] {
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  const hidden = document.visibilityState === "hidden";
  return [...bySlot.values()].map((e) => {
    // Moved to another place in the page (a reused element): make the new path see-through.
    if (e.shown && e.v.parentElement !== e.path[0]) {
      hidePicture(e);
      showPicture(e);
    }
    const r = e.v.getBoundingClientRect();
    // Every reel within a screen of the view is kept drawing (under its cover photo until its own
    // picture is up), so a swipe never uncovers an empty spot. Android also only draws into a picture
    // that's on screen, and needs a frame or two to start drawing.
    const near = vh;
    const onScreen = r.width > 0 && r.height > 0 && r.bottom > -near && r.top < vh + near && r.right > 0 && r.left < vw;
    const feed = inFeed(e.v);
    const inside = feed
      ? (() => {
          const f = feed.getBoundingClientRect();
          return { cx: r2(r.left - f.left - feed.clientLeft + feed.scrollLeft), cy: r2(r.top - f.top - feed.clientTop + feed.scrollTop) };
        })()
      : {};
    return {
      slot: e.slot,
      x: r2(r.left),
      y: r2(r.top),
      w: r2(r.width),
      h: r2(r.height),
      visible: !hidden && e.v.isConnected && (e.shown || isAndroid()) && onScreen && e.v.offsetParent !== null,
      ...inside,
    };
  });
}

function frame() {
  raf = 0;
  const p = plugin();
  if (!p) return;
  const m = measure();
  const key = JSON.stringify(m);
  if (key !== last) {
    last = key;
    void p.layout(m).catch(() => {});
  }
  if (bySlot.size) raf = requestAnimationFrame(frame);
}

function schedule() {
  if (!raf && typeof window !== "undefined") raf = requestAnimationFrame(frame);
}
