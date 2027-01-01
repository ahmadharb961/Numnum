"use client";

import { noticeText } from "@/lib/preorder";
import { onAppLeaveReturn } from "@/lib/app-return";
import { notePlayError, noteReturn, noteStarted, recentReturn, reelStuck, reportReels } from "@/lib/reel-health";
import { useAdHold } from "@/lib/ad-hold";
import { adEvent } from "@/lib/ad-events";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { prefetchPage } from "@/lib/prefetch";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { BadgePercent, Bookmark, Check, UserPlus, ChevronLeft, ChevronRight, Eye, FastForward, Heart, Loader2, MapPin, Play, Plus, Send, Store, Volume2, VolumeX, RotateCcw, X } from "lucide-react";
import type { PublicReel } from "@/server/feed";
import { formatMoney } from "@/lib/money";
import { dealText } from "@/lib/deals";
import { cn, compactNumber } from "@/lib/utils";
import { VerifiedBadge, RatingPill } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { ItemSheet, prefetchItem } from "./item-sheet";
import { api, track } from "./track";
import { HlsVideo } from "@/components/hls-video";
import { reportWatch } from "@/lib/watch-report";
import { goBack, previousPage } from "@/components/back-button";
import { pooledVideo, primeKeptVideos, stashVideo, unlockPooledVideos, warmVideo } from "./video-pool";
import { useReelTiming } from "@/lib/reel-timing";
import { playsHlsNatively } from "@/lib/video-src";
import { markFeedReady, registerFeed, whenFeedReady } from "@/lib/feed-ready";
import { LocationChip } from "./location-picker";
import { formatKm } from "@/lib/geo";
import { Logo } from "@/components/logo";
import { useLocale, useT } from "@/i18n/client";
import { useLoginGate } from "./login-gate";
import { ReportButton } from "./report-button";
import { ShareSheet } from "./share-sheet";
import { setFollowing, useFollowState } from "./follow-store";

export type FeedReel = PublicReel & {
  liked?: boolean;
  saved?: boolean;
  /** The viewer follows this reel's restaurant. */
  following?: boolean;
  /** The viewer's own reel (their creator profile or their restaurant): nothing to follow. */
  mine?: boolean;
  /** A sponsored reel: its ad (the "Ad" label and its statistics). */
  adId?: string | null;
};

type Props = {
  initial: FeedReel[];
  initialCursor: number | null;
  minViewMs: number;
  /** When set, the feed is a fixed list (e.g. a restaurant's reels) and shows a back button. */
  fixed?: boolean;
  startIndex?: number;
  excludeIds?: string[];
  backHref?: string;
  locationLabel?: string | null;
  /** Fixed lists: what this list is (e.g. "$3 – $5 reels"), shown beside the back button with "3 / 6". */
  title?: string;
};

/** Opens the connection to the video host (Cloudflare) while the page loads: saves several round
 *  trips on 4G before the first reel's first frame. */
function usePreconnect(url: string | null | undefined) {
  useEffect(() => {
    if (!url || !/^https?:\/\//.test(url)) return;
    const origin = new URL(url).origin;
    if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return;
    const l = document.createElement("link");
    l.rel = "preconnect";
    l.href = origin;
    l.crossOrigin = "anonymous";
    document.head.appendChild(l);
  }, [url]);
}

// The home feed as you left it (tab, reels, the reel you were on), so Back from a restaurant or a
// dish returns to that very reel, like TikTok/Instagram. Kept for this visit only.
type FeedMemory = {
  tab: "foryou" | "following";
  reels: FeedReel[];
  cursor: number | null;
  active: number;
  tabs: Record<"foryou" | "following", { reels: FeedReel[]; cursor: number | null; index: number; at: number } | null>;
  at: number;
};
const MEMORY_MS = 30 * 60_000;
let feedMemory: FeedMemory | null = null;

export function ReelFeed({ initial, initialCursor, minViewMs, fixed, startIndex = 0, excludeIds = [], backHref, locationLabel = null, title }: Props) {
  const t = useT();
  const { requireLogin, askLogin, loggedIn } = useLoginGate();
  const router = useRouter();
  const home = !fixed && !backHref;
  const [restored] = useState(() => (home && feedMemory && Date.now() - feedMemory.at < MEMORY_MS && feedMemory.reels.length ? feedMemory : null));
  const [reels, setReels] = useState<FeedReel[]>(restored?.reels ?? initial);
  const [cursor, setCursor] = useState<number | null>(fixed ? null : restored ? restored.cursor : initialCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  // Home feed tabs: "For you" (ranked) and "Following" (newest from followed restaurants).
  const [tab, setTab] = useState<"foryou" | "following">(restored?.tab ?? "foryou");
  const [tabLoading, setTabLoading] = useState(false);
  // Each tab keeps its reels and the reel you were on, so switching back and forth is instant and
  // returns you to the same place (Following is also preloaded once the first reel plays).
  type TabState = { reels: FeedReel[]; cursor: number | null; index: number; at: number };
  const tabs = useRef<Record<"foryou" | "following", TabState | null>>(restored?.tabs ?? { foryou: null, following: null });
  // Current tab and reel for async callbacks (a fetch finishing after the person switched again).
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const [active, setActive] = useState(restored?.active ?? startIndex);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [incoming, setIncoming] = useState<number | null>(null);
  // Until the first reel plays, it gets the whole connection: no other reel's video or cover loads.
  const [started, setStarted] = useState(false);
  // Reels whose first seconds are downloaded. Loading is queued like Instagram: the next reel first,
  // then the one after it, then the current reel buffers further, so on a weak connection the
  // next swipe is ready instead of three videos splitting the bandwidth.
  const [buffered, setBuffered] = useState<Set<string>>(() => new Set());
  // One stable object for every slide's buttons, so a swipe only re-renders the reels whose own
  // state changed (smooth on cheaper phones) instead of every reel in the list.
  const actions = useRef<SlideActions>(null as unknown as SlideActions);
  const markBuffered = useCallback((id: string) => setBuffered((b) => (b.has(id) ? b : new Set(b).add(id))), []);
  // The reel on screen comes first: until its picture is moving (and whenever it freezes), no other
  // reel loads, so it gets the whole connection. Measured on real phones in Lebanon (~5 Mbps):
  // reels left waiting while others loaded took 3–20 s or never started.
  const [activePlaying, setActivePlaying] = useState(false);
  const activePlayingRef = useRef(false);
  activePlayingRef.current = activePlaying;
  useEffect(() => setActivePlaying(false), [active]);
  usePreconnect(initial[startIndex]?.videoUrl ?? initial[0]?.videoUrl);
  // Back on the home feed: straight to the reel you were on (before the first paint), and on
  // leaving, remember where you are and keep that reel's video loaded for your return.
  const latest = useRef({ tab, reels, cursor, active });
  latest.current = { tab, reels, cursor, active };
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (restored && root) root.scrollTop = restored.active * root.clientHeight;
    return () => {
      if (!home) return;
      const now = latest.current;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the latest tabs on leaving, on purpose
      feedMemory = { ...now, tabs: { ...tabs.current }, at: Date.now() };
      stashVideo(now.reels[now.active]?.videoUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The dish of the reel on screen (and the next one) loads in the background: "Order" opens instantly.
  useEffect(() => {
    const cancelReady = whenFeedReady(() => prefetchItem(reels[active]?.item.id), 3000);
    let next: ReturnType<typeof setTimeout> | undefined;
    const cancelNext = whenFeedReady(() => (next = setTimeout(() => prefetchItem(reels[active + 1]?.item.id), 1200)), 3000);
    return () => {
      cancelReady();
      cancelNext();
      clearTimeout(next);
    };
  }, [active, reels]);
  // Registered before any other component's effects run, so they know to wait for the first reel.
  useLayoutEffect(() => registerFeed(), []);
  // The first reel playing frees the connection for everything else (tabs, dishes, prompts).
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    // "playing" fires as soon as play() is accepted, even while still waiting for data; the clock
    // actually moving is the real signal that frames are on screen.
    const onTime = (e: Event) => {
      if ((e.target as HTMLVideoElement).currentTime < 0.1) return;
      root.removeEventListener("timeupdate", onTime, { capture: true });
      markFeedReady();
      setStarted(true);
    };
    root.addEventListener("timeupdate", onTime, { capture: true });
    return () => root.removeEventListener("timeupdate", onTime, { capture: true });
  }, []);
  // Sound on by default. Browsers block sound until the visitor first taps the page: then the
  // reel plays muted ("soundBlocked") and the first tap turns sound on. A manual mute is remembered.
  const [muted, setMuted] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const unlockedAt = useRef(0);
  const [sheet, setSheet] = useState<{ itemId: string; reelId: string } | null>(null);
  const [panel, setPanel] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  // Jump to deep-linked index once
  useEffect(() => {
    if (startIndex > 0 && containerRef.current) {
      const el = containerRef.current.children[startIndex] as HTMLElement | undefined;
      el?.scrollIntoView({ behavior: "instant" as ScrollBehavior });
    }
    track("homepage_opened");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      if (localStorage.getItem("nn_muted") === "1") setMuted(true);
    } catch {}
  }, []);

  const toggleMute = () => {
    setMuted((m) => {
      try {
        localStorage.setItem("nn_muted", m ? "0" : "1");
      } catch {}
      return !m;
    });
    setSoundBlocked(false);
  };

  // First tap/click/key after a blocked start: unmute inside the gesture. iOS only counts
  // touchend/click (not touchstart/pointerdown) and allows sound per <video> element, so all
  // pooled elements are unlocked here and every following reel plays with sound.
  useEffect(() => {
    if (!soundBlocked) return;
    let busy = false;
    const unlock = () => {
      if (busy) return;
      busy = true;
      unlockedAt.current = Date.now();
      const active = document.querySelector<HTMLVideoElement>("section[data-active='true'] video");
      void unlockPooledVideos(active).then((ok) => {
        busy = false;
        if (ok) {
          setSoundBlocked(false);
          setMuted(false);
        } else if (active) {
          active.muted = true;
          void active.play().catch(() => {});
        }
      });
    };
    const events = ["touchend", "click", "keydown"] as const;
    events.forEach((ev) => window.addEventListener(ev, unlock, { capture: true }));
    return () => events.forEach((ev) => window.removeEventListener(ev, unlock, { capture: true }));
  }, [soundBlocked]);

  // Desktop: arrow keys move between reels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [role=dialog]")) return;
      const root = containerRef.current;
      if (!root) return;
      e.preventDefault();
      root.scrollBy({ top: (e.key === "ArrowDown" ? 1 : -1) * root.clientHeight, behavior: "smooth" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Track which slide is visible
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.6) setActive(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { root, threshold: [0.6] },
    );
    Array.from(root.children).forEach((c) => io.observe(c));
    return () => io.disconnect();
    // The list itself, not its length: switching tab to a list of the same length swaps every slide.
  }, [reels]);

  // TikTok/Instagram: the next reel starts playing (silently) on the first frame the feed moves
  // toward it, so it's already playing when the swipe settles. Read from the scroll position, which
  // catches a quick flick that would skip past any visibility threshold.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const h = root.clientHeight || 1;
        const pos = root.scrollTop / h;
        const next = pos > active + 0.02 ? active + 1 : pos < active - 0.02 ? active - 1 : null;
        setIncoming(next !== null && next >= 0 && next < reels.length ? next : null);
      });
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [active, reels.length]);
  useEffect(() => setIncoming(null), [active]);

  const loadMore = useCallback(async () => {
    if (loadingMore || cursor === null) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ cursor: String(cursor) });
      if (excludeIds.length) params.set("exclude", excludeIds.join(","));
      if (tab === "following") params.set("tab", "following");
      const res = await fetch(`/api/feed?${params}`);
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { reels: FeedReel[]; nextCursor: number | null };
      setReels((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...data.reels.filter((r) => !seen.has(r.id))];
      });
      setCursor(data.nextCursor);
    } catch {
      toast("Couldn't load more reels. Check your connection.", "error");
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, excludeIds, toast, tab]);

  async function fetchTab(which: "foryou" | "following"): Promise<TabState | null> {
    const res = await fetch(which === "following" ? "/api/feed?tab=following" : "/api/feed").catch(() => null);
    if (!res?.ok) return null;
    const data = (await res.json()) as { reels: FeedReel[]; nextCursor: number | null };
    return { reels: data.reels, cursor: data.nextCursor, index: 0, at: Date.now() };
  }

  function showTab(next: "foryou" | "following", st: TabState) {
    setReels(st.reels);
    setCursor(st.cursor);
    setActive(st.index);
    // Back to the reel you were on, without animating through the others.
    requestAnimationFrame(() => {
      const root = containerRef.current;
      if (root) root.scrollTo({ top: st.index * root.clientHeight });
    });
  }

  // Home tapped while already on Home: back to the top with fresh reels, like TikTok/Instagram.
  // The reels shown stay until the new ones arrive (no blank screen).
  const homeTap = useRef<() => void>(() => {});
  // After the fresh reels are on screen, make sure the feed is at the very top.
  const toTop = useRef(false);
  useLayoutEffect(() => {
    if (!toTop.current) return;
    toTop.current = false;
    containerRef.current?.scrollTo({ top: 0 });
    setActive(0);
  }, [reels]);
  homeTap.current = () => {
    if (fixed || backHref) return;
    containerRef.current?.scrollTo({ top: 0 });
    setActive(0);
    setIncoming(null);
    if (tab === "following" && !loggedIn) return;
    void fetchTab(tab).then((fresh) => {
      if (!fresh || !fresh.reels.length) return;
      tabs.current[tab] = fresh;
      setBuffered(new Set());
      setReels(fresh.reels);
      setCursor(fresh.cursor);
      setActive(0);
      toTop.current = true;
    });
  };
  useEffect(() => {
    const on = () => homeTap.current();
    window.addEventListener("nn:home-tap", on);
    return () => window.removeEventListener("nn:home-tap", on);
  }, []);

  async function switchTab(next: "foryou" | "following") {
    const root = containerRef.current;
    if (next === tab) {
      root?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    tabs.current[tab] = { reels, cursor, index: active, at: tabs.current[tab]?.at ?? Date.now() };
    // The reel you're leaving keeps what it downloaded (instant when you come back), and the other
    // tab's reel, loaded in advance, may play with sound: this tap allows it.
    stashVideo(reels[active]?.videoUrl);
    const back = tabs.current[next];
    if (back) stashVideo(back.reels[back.index]?.videoUrl); // the reel you return to, if still loaded
    primeKeptVideos();
    setTab(next);
    setIncoming(null);
    setBuffered(new Set());
    const saved = tabs.current[next];
    if (saved) {
      showTab(next, saved);
      // A Following list older than a minute refreshes quietly; it replaces what's shown only if
      // they haven't started scrolling it.
      if (next === "following" && Date.now() - saved.at > 60_000) {
        void fetchTab("following").then((fresh) => {
          if (!fresh) return;
          tabs.current.following = fresh;
          if (tabRef.current === "following" && activeRef.current === 0) {
            setReels(fresh.reels);
            setCursor(fresh.cursor);
          }
        });
      }
      return;
    }
    setActive(0);
    root?.scrollTo({ top: 0 });
    setReels([]);
    setCursor(null);
    if (next === "following" && !loggedIn) return; // the empty state asks them to log in
    setTabLoading(true);
    const st = await fetchTab(next);
    setTabLoading(false);
    if (!st) return toast("Couldn't load more reels. Check your connection.", "error");
    tabs.current[next] = st;
    if (tabRef.current === next) showTab(next, st);
  }

  // Preload Following (its list, first cover and first seconds of video) once the first reel
  // plays, so the first switch is instant. The video waits a little more, so the next For You reel
  // gets its head start first.
  useEffect(() => {
    if (fixed || backHref || !loggedIn) return;
    let warmTimer: number | undefined;
    const warmOther = () => {
      const other = tabs.current[tabRef.current === "following" ? "foryou" : "following"];
      const reel = other?.reels[other.index];
      // (not when it's the very reel playing now: it's already loaded)
      if (!reel || reel.videoUrl === latest.current.reels[latest.current.active]?.videoUrl) return;
      const warmWhenFree = () => (activePlayingRef.current ? warmVideo(reel.videoUrl) : (warmTimer = window.setTimeout(warmWhenFree, 2000)));
      warmTimer = window.setTimeout(warmWhenFree, 2500);
    };
    const cancel = whenFeedReady(() => {
      if (tabs.current.following) return warmOther();
      void fetchTab("following").then((st) => {
        if (!st || tabs.current.following) return;
        tabs.current.following = st;
        const poster = st.reels[0]?.posterUrl;
        if (poster) new Image().src = poster;
        if (tabRef.current === "foryou") warmOther();
      });
    }, 4000);
    return () => {
      cancel();
      window.clearTimeout(warmTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedIn, fixed, backHref]);

  useEffect(() => {
    if (active >= reels.length - 3) void loadMore();
  }, [active, reels.length, loadMore]);

  const patch = (id: string, p: Partial<FeedReel>) => setReels((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));

  async function follow(r: FeedReel) {
    if (!requireLogin("follow", `/reel/${r.id}`)) return;
    // Shared follow state: every reel of this restaurant and its page update at once (follow-store).
    const res = await setFollowing(r.restaurant.id, true);
    if (res === "ok") {
      toast(t("Following {name}", { name: r.restaurant.name }), "success");
      // Their reels belong in Following now: refresh it in the background.
      tabs.current.following = null;
      void fetchTab("following").then((st) => {
        if (st && !tabs.current.following) tabs.current.following = st;
      });
    } else if (res === "login") askLogin("follow", `/reel/${r.id}`);
    else toast("Couldn't follow. Check your connection.", "error");
  }

  async function like(r: FeedReel) {
    if (!requireLogin("like", `/reel/${r.id}`)) return;
    patch(r.id, { liked: !r.liked, likeCount: r.likeCount + (r.liked ? -1 : 1) });
    try {
      const res = await api<{ liked: boolean; likeCount: number }>(`/api/reels/${r.id}/like`);
      patch(r.id, { liked: res.liked, likeCount: res.likeCount });
    } catch (e) {
      patch(r.id, { liked: r.liked, likeCount: r.likeCount });
      if ((e as { status?: number }).status === 401) askLogin("like", `/reel/${r.id}`); // session expired
    }
  }

  async function save(r: FeedReel) {
    if (!requireLogin("save", `/reel/${r.id}`)) return;
    patch(r.id, { saved: !r.saved });
    try {
      const res = await api<{ saved: boolean }>("/api/save", { type: "REEL", refId: r.id });
      patch(r.id, { saved: res.saved });
      toast(res.saved ? t("Saved") : t("Removed from saved"));
    } catch (e) {
      patch(r.id, { saved: r.saved });
      if ((e as { status?: number }).status === 401) askLogin("save", `/reel/${r.id}`);
    }
  }

  // Share: WhatsApp first, then copy link / the phone's menu (ShareSheet).
  const [shareFor, setShareFor] = useState<FeedReel | null>(null);
  function share(r: FeedReel) {
    setShareFor(r);
  }
  const shareMessage = (r: FeedReel) => {
    const price = formatMoney(r.dealPriceCents ?? r.item.priceCents, r.item.currency);
    const deal = r.deal ? (() => { const d = dealText(r.deal, r.item.currency, r.deal.onDish ? r.item.name : null); return ` · ${t(d.k, d.v)}`; })() : "";
    return `${t("{dish} at {restaurant}", { dish: r.item.name, restaurant: r.restaurant.name })} · ${price}${deal} 🔥`;
  };


  return (
    <div className={cn("relative bg-black text-white transition-[padding] duration-300", panel && "lg:pe-[400px]")}>
      {(fixed || backHref) && (
        <button onClick={() => goBack(router, backHref ?? "/")} data-testid="reel-back" className="absolute start-3 z-30 grid h-10 w-10 place-items-center rounded-full bg-black/40 backdrop-blur" style={{ top: "calc(var(--safe-top) + 12px)" }} aria-label={t("Back")}>
          <ChevronLeft className="rtl:-scale-x-100 h-6 w-6" />
        </button>
      )}
      {fixed && title && (
        <div className="pointer-events-none absolute inset-x-0 z-20 flex justify-center px-16" style={{ top: "calc(var(--safe-top) + 18px)" }}>
          <span className="max-w-full truncate rounded-full bg-black/45 px-3 py-1.5 text-[13px] font-bold backdrop-blur" data-testid="reel-list-title">
            {title} · <span dir="ltr">{Math.min(active + 1, reels.length)} / {reels.length}</span>
          </span>
        </div>
      )}
      {!fixed && !backHref && (
        // One row, like TikTok: logo · For you / Following · location pin · sound (sound button below).
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-2 bg-gradient-to-b from-black/60 to-transparent pb-8 pe-[60px] ps-3 max-[359px]:pe-[56px] lg:hidden" style={{ paddingTop: "calc(var(--safe-top) + 12px)" }}>
          <Logo className="h-7 shrink-0 text-white drop-shadow" />
          {/* Centred on the screen itself, not between the logo and the pin. */}
          <div className="pointer-events-auto absolute left-1/2 flex -translate-x-1/2 items-center gap-4 text-[15px] font-extrabold text-shadow max-[359px]:gap-2.5 max-[359px]:text-[13px]" role="tablist" aria-label={t("Feed")}>
            {(["foryou", "following"] as const).map((k) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => switchTab(k)} className={cn("relative whitespace-nowrap py-1.5 transition", tab === k ? "text-white" : "text-white/60")} data-testid={`tab-${k}`}>
                {k === "foryou" ? t("For you") : t("Following")}
                {tab === k && <span className="absolute inset-x-1 -bottom-0.5 h-[3px] rounded-full bg-white" />}
              </button>
            ))}
          </div>
          <span className="pointer-events-auto ms-auto shrink-0">
            <LocationChip label={locationLabel} dark compact />
          </span>
        </div>
      )}
      {!fixed && !backHref && (
        // Desktop has no top bar: the tabs sit at the top of the video column, centred on the
        // visible feed (the restaurant panel takes 400px at the end side when it's open).
        <div className={cn("pointer-events-none absolute inset-x-0 top-12 z-30 hidden justify-center transition-[padding] duration-300 lg:flex", panel && "lg:pe-[400px]")}>
          <div className="pointer-events-auto flex items-center gap-5 text-[15px] font-extrabold text-shadow" role="tablist" aria-label={t("Feed")} data-testid="desktop-tabs">
            {(["foryou", "following"] as const).map((k) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => switchTab(k)} className={cn("relative pb-1.5 transition", tab === k ? "text-white" : "text-white/60")}>
                {k === "foryou" ? t("For you") : t("Following")}
                {tab === k && <span className="absolute inset-x-1 bottom-0 h-[3px] rounded-full bg-white" />}
              </button>
            ))}
          </div>
        </div>
      )}
      {/* While the browser holds sound back (until the first tap), the sound button pulses instead of a text prompt. */}
      <button onClick={toggleMute} className={cn("absolute end-3 z-30 grid h-10 w-10 place-items-center rounded-full bg-black/40 backdrop-blur", panel && "lg:end-[412px]")} style={{ top: "calc(var(--safe-top) + 12px)" }} aria-label={soundBlocked ? t("Tap for sound") : muted ? t("Unmute") : t("Mute")} data-testid="sound-button">
        {soundBlocked && <span className="pointer-events-none absolute inset-0 animate-pulse rounded-full ring-2 ring-white/80" />}
        {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
      </button>

      {(() => {
        actions.current = {
          soundBlocked: () => {
            setMuted(true);
            // Someone who chose mute doesn't need the "Tap for sound" prompt.
            let prefersMuted = false;
            try {
              prefersMuted = localStorage.getItem("nn_muted") === "1";
            } catch {}
            if (!prefersMuted) setSoundBlocked(true);
          },
          justUnlocked: () => Date.now() - unlockedAt.current < 700,
          follow,
          like,
          save,
          share,
          restaurant: () => setPanel(true),
          open: (r) => setSheet({ itemId: r.item.id, reelId: r.id }),
        };
        return null;
      })()}
      {shareFor && (
        <ShareSheet
          open
          onClose={() => setShareFor(null)}
          title={t("{dish} at {restaurant}", { dish: shareFor.item.name, restaurant: shareFor.restaurant.name })}
          message={shareMessage(shareFor)}
          path={`/reel/${shareFor.id}`}
          onShared={(via) => {
            track("reel_shared", { reelId: shareFor.id });
            patch(shareFor.id, { shareCount: shareFor.shareCount + 1 });
            void via;
          }}
        />
      )}
      {/* overflow-anchor none: when the list is replaced (Home tap), stay at the top rather than following the old reel. */}
      <div ref={containerRef} className="h-feed snap-feed no-scrollbar overflow-y-scroll [overflow-anchor:none]">
        {reels.map((r, i) => (
          <ReelSlide
            key={r.id}
            reel={r}
            index={i}
            active={i === active}
            // The previous reel and the next two have a player; the current one and the next two
            // download ahead, so a swipe (even a quick double swipe) lands on a reel that's ready.
            near={i === active || (started && i >= active - 1 && i <= active + 2)}
            preloadFull={i === active || (started && activePlaying && (i === active + 1 || (i === active + 2 && (!reels[active + 1] || buffered.has(reels[active + 1].id)))))}
            showImages={started || i === active}
            deepBuffer={i === active && (!reels[active + 1] || buffered.has(reels[active + 1].id))}
            onBuffered={markBuffered}
            onPlayingChange={i === active ? setActivePlaying : undefined}
            peek={i === incoming && i !== active}
            muted={muted}
            minViewMs={minViewMs}
            actions={actions}
          />
        ))}
        {reels.length === 0 && tab === "following" && (
          <div className="grid h-feed place-items-center px-8 text-center" data-testid="following-empty">
            {tabLoading ? (
              <Loader2 className="h-8 w-8 animate-spin text-white/70" />
            ) : (
              <div>
                <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-white/10">
                  <UserPlus className="h-8 w-8" />
                </div>
                <h2 className="mt-4 text-xl font-bold">{loggedIn ? t("You're not following any restaurants yet") : t("Follow your favourite restaurants")}</h2>
                <p className="mt-1 text-sm text-white/70">{t("Tap + on a restaurant's picture in any reel. Their new reels and deals show up here, and we'll let you know.")}</p>
                {loggedIn ? (
                  <button onClick={() => switchTab("foryou")} className="mt-5 inline-flex h-11 items-center rounded-xl bg-brand-500 px-5 font-semibold">
                    {t("Discover reels")}
                  </button>
                ) : (
                  <button onClick={() => askLogin("follow", "/")} className="mt-5 inline-flex h-11 items-center rounded-xl bg-brand-500 px-5 font-semibold">
                    {t("Log in")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {reels.length === 0 && tab === "foryou" && (
          <div className="grid h-feed place-items-center px-8 text-center">
            <div>
              <div className="text-5xl">🍔</div>
              <h2 className="mt-4 text-xl font-bold">{t("No reels yet")}</h2>
              <p className="mt-1 text-sm text-white/70">{t("Restaurants are cooking up their first videos. Explore menus in the meantime.")}</p>
              <Link prefetch href="/restaurants" className="mt-5 inline-flex h-11 items-center rounded-xl bg-brand-500 px-5 font-semibold">
                {t("Browse restaurants")}
              </Link>
            </div>
          </div>
        )}
        {loadingMore && (
          <div className="grid h-24 snap-start place-items-center">
            <Loader2 className="h-6 w-6 animate-spin text-white/70" />
          </div>
        )}
      </div>
      <ItemSheet itemId={sheet?.itemId ?? null} reelId={sheet?.reelId} open={!!sheet} onClose={() => setSheet(null)} />
      {panel && reels[active] && <RestaurantPanel reel={reels[active]} onClose={() => setPanel(false)} onItem={(itemId) => setSheet({ itemId, reelId: reels[active].id })} />}
    </div>
  );
}

type SlideActions = {
  soundBlocked: () => void;
  follow: (r: FeedReel) => void;
  justUnlocked: () => boolean;
  like: (r: FeedReel) => void;
  save: (r: FeedReel) => void;
  share: (r: FeedReel) => void;
  restaurant: () => void;
  open: (r: FeedReel) => void;
};

const ReelSlide = memo(function ReelSlide({
  reel,
  index,
  active,
  near,
  preloadFull,
  deepBuffer,
  onBuffered,
  onPlayingChange,
  peek,
  showImages,
  muted,
  minViewMs,
  actions,
}: {
  reel: FeedReel;
  index: number;
  active: boolean;
  near: boolean;
  preloadFull: boolean;
  /** The reel on screen may buffer further ahead (once the next reel has its first seconds). */
  deepBuffer: boolean;
  onBuffered: (id: string) => void;
  /** The reel on screen reports whether its picture is moving (false while waiting or frozen). */
  onPlayingChange?: (playing: boolean) => void;
  /** Sliding in (20–60% on screen): plays silently so it's already moving when the swipe ends. */
  peek: boolean;
  /** Cover and logo load (all but the first reel wait until it plays). */
  showImages: boolean;
  muted: boolean;
  minViewMs: number;
  actions: React.MutableRefObject<SlideActions>;
}) {
  const t = useT();
  const { loggedIn } = useLoginGate();
  const locale = useLocale();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // The <video> this reel plays in, as state too: when it changes while the reel stays on screen
  // (switching tab to a list where the same reel is first), playback starts again on the new one.
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const bindVideo = useCallback((v: HTMLVideoElement | null) => {
    videoRef.current = v;
    setVideoEl(v);
  }, []);
  const onSoundBlocked = () => actions.current.soundBlocked();
  const justUnlocked = () => actions.current.justUnlocked();
  const onLike = () => actions.current.like(reel);
  const onSave = () => actions.current.save(reel);
  const onShare = () => actions.current.share(reel);
  const onRestaurant = () => actions.current.restaurant();
  const onOpen = () => {
    adEvent(reel.adId, "tap");
    actions.current.open(reel);
  };
  const adDone = useRef(false);
  const [justFollowed, setJustFollowed] = useState(false);
  const { following } = useFollowState(reel.restaurant.id, !!reel.following);
  const onFollow = () => {
    actions.current.follow(reel);
    setJustFollowed(true);
    setTimeout(() => setJustFollowed(false), 1500);
  };
  // Pooled <video> elements exist only in the browser: attach after mount (poster shows meanwhile).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [paused, setPaused] = useState(false);
  const adHold = useAdHold();
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const adHoldRef = useRef(adHold);
  adHoldRef.current = adHold;
  useReelTiming(active, videoEl, reel.id);
  const [buffering, setBuffering] = useState(false);
  // The loading circle only shows for a real wait, not a split-second one while a reel starts.
  const spinTimer = useRef<number | null>(null);
  const waiting = (on: boolean) => {
    if (spinTimer.current != null) window.clearTimeout(spinTimer.current);
    spinTimer.current = null;
    if (on) spinTimer.current = window.setTimeout(() => setBuffering(true), 450);
    else setBuffering(false);
  };
  useEffect(() => () => {
    if (spinTimer.current != null) window.clearTimeout(spinTimer.current);
  }, []);
  const [failed, setFailed] = useState(false);
  // The adaptive copy failed to load: play the backup (light MP4 / Cloudflare) before giving up.
  const [useBackup, setUseBackup] = useState(false);
  const videoSrc = useBackup && reel.backupVideoUrl ? reel.backupVideoUrl : reel.videoUrl;
  const failOver = useCallback(() => {
    if (!useBackup && reel.backupVideoUrl) setUseBackup(true);
    else setFailed(true);
  }, [useBackup, reel.backupVideoUrl]);
  const [likeAnim, setLikeAnim] = useState(false);
  const watched = useRef(0);
  const lastTick = useRef<number | null>(null);
  const viewSent = useRef(false);
  // Watch time already reported: each time the reel leaves the screen, its new total is reported
  // (the feed learns what's watched through and what's swiped past).
  const reported = useRef(0);
  const reelId = reel.id;
  useEffect(() => {
    if (active) return;
    if (watched.current > reported.current) {
      reported.current = watched.current;
      reportWatch(reelId, watched.current);
    }
  }, [active, reelId]);
  useEffect(
    () => () => {
      if (watched.current > reported.current) reportWatch(reelId, watched.current);
    },
    [reelId],
  );
  const lastTap = useRef(0);
  // Press and hold the left or right edge of a reel: it plays at 2x until released (like Instagram).
  const [fast, setFast] = useState(false);
  const hold = useRef<{ timer: number | null; x: number; y: number; on: boolean; until: number }>({ timer: null, x: 0, y: 0, on: false, until: 0 });

  // Back from another app: the iPhone paused the reel on screen, play it again (below).
  // Also a safety net: the reel on screen should be playing (not paused by a tap, not held for an
  // ad) but is stopped for 1.5 s, whatever stopped it: ask it to play again.
  const [foreground, setForeground] = useState(0);
  useEffect(() => {
    if (!active) return;
    const off = onAppLeaveReturn(
      () => {},
      (how) => {
        noteReturn();
        setForeground((n) => n + 1);
        window.setTimeout(() => reportReels("return", how, videoRef.current), 3000);
      },
    );
    let stoppedSince = 0;
    let stillSince = 0;
    let lastT = -1;
    const tick = window.setInterval(() => {
      const v = videoRef.current;
      const shouldPlay = !pausedRef.current && !adHoldRef.current && document.visibilityState !== "hidden";
      if (!v || !shouldPlay || v.ended) {
        stoppedSince = stillSince = 0;
        return;
      }
      // Moving: reels are alive.
      if (v.currentTime !== lastT && !v.paused) {
        if (lastT >= 0) noteStarted();
        lastT = v.currentTime;
        stoppedSince = stillSince = 0;
        return;
      }
      lastT = v.currentTime;
      if (!stillSince) stillSince = Date.now();
      else if (Date.now() - stillSince > 6000) {
        stillSince = 0;
        reelStuck(v);
      }
      if (!v.paused) return;
      if (!stoppedSince) stoppedSince = Date.now();
      else if (Date.now() - stoppedSince > 1500) {
        stoppedSince = 0;
        setForeground((n) => n + 1);
      }
    }, 500);
    return () => {
      off();
      window.clearInterval(tick);
    };
  }, [active]);

  // Play / pause based on visibility
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // Answers to a request made by an earlier run of this effect (the reel left the screen, or its
    // <video> changed) are ignored: only the latest request decides (muted retry, play button).
    let live = true;
    let retry: (() => void) | null = null;
    let aborts = 0;
    const attempt = (): void =>
      void v.play().catch((e: Error) => {
        if (!live) return;
        // The player (hls.js) attached the video after play() was asked, which cancels the request
        // (a reel that's on screen as soon as it appears: first load, switching tab, coming Back).
        // Not a refusal: play as soon as it can.
        if (e.name === "AbortError" && aborts++ < 3) {
          if (retry) v.removeEventListener("canplay", retry);
          retry = () => live && attempt();
          v.addEventListener("canplay", retry, { once: true });
          if (v.readyState >= 3) {
            v.removeEventListener("canplay", retry);
            retry();
          }
          return;
        }
        // Sound before any tap is blocked: play muted instead and let the feed offer sound.
        if (e.name === "NotAllowedError" && !v.muted) {
          v.muted = true;
          onSoundBlocked();
          return attempt();
        }
        // autoplay can be blocked (e.g. low-power mode); show play affordance
        notePlayError(e.name || "error");
        // Right after coming back from another app, a refused play means the phone's video player
        // is dead, not that autoplay is off: recover (reload the feed once) instead of a play button.
        if (recentReturn()) return reelStuck(v);
        setPaused(true);
      });
    if (active && !paused && !adHold) {
      v.muted = muted; // a reel warmed up in advance was started muted
      attempt();
    } else {
      v.pause();
    }
    if (!active) {
      lastTick.current = null;
    }
    return () => {
      live = false;
      if (retry) v.removeEventListener("canplay", retry);
    };
  }, [active, paused, near, mounted, videoEl, adHold, foreground]);

  useEffect(() => {
    if (!active) setPaused(false);
  }, [active]);

  // iPhone/Safari ignore preload for a video that isn't playing, so the next reels would start
  // from nothing on every swipe. Start each upcoming reel muted for a moment so Safari fetches its
  // first seconds, then stop it at the beginning. (Other browsers buffer it via hls.js / preload.)
  useEffect(() => {
    const v = videoRef.current;
    if (!v || active || peek || !preloadFull || !reel.videoUrl) return;
    // Only where Safari's own player plays the reel (older iPhones): hls.js loads ahead by itself.
    if (!playsHlsNatively(v) || !/\.m3u8(\?|$)/.test(reel.videoUrl)) return;
    let stop = false;
    // Its first 2 seconds (one whole piece) are in: a swipe then starts at once even on a slow line.
    // Stopping at the first frame left Safari almost nothing, and swipes waited 3–11 s (Dec 26).
    const firstPieceIn = () => {
      for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= 0.5 && v.buffered.end(i) >= Math.min(2, (v.duration || 2) - 0.1)) return true;
      return false;
    };
    const warm = () => {
      if (stop || firstPieceIn()) return;
      v.muted = true;
      const t0 = Date.now();
      const done = () => {
        v.removeEventListener("timeupdate", back);
        v.removeEventListener("progress", back);
      };
      const back = () => {
        if (!stop && !firstPieceIn() && Date.now() - t0 < 4000) return; // keep loading (4 s at most)
        done();
        if (stop) return;
        v.pause();
        v.currentTime = 0;
      };
      v.addEventListener("timeupdate", back);
      v.addEventListener("progress", back);
      void v.play().catch(done);
    };
    const t = window.setTimeout(warm, 250); // after the reel on screen has started
    return () => {
      stop = true;
      window.clearTimeout(t);
    };
  }, [active, peek, preloadFull, mounted, near, reel.videoUrl]);

  // Sliding in: start playing silently from the beginning, so the reel is already moving when the
  // swipe settles (it then picks up the sound setting). Swiped back: stop and rewind.
  const router = useRouter();
  const creatorHandle = reel.creator?.handle;
  useEffect(() => {
    // The pages a tap on this reel opens are ready before the tap: the restaurant, and the creator.
    if (active && showImages)
      return whenFeedReady(() => {
        prefetchPage(router, `/r/${reel.restaurant.slug}`);
        if (creatorHandle) prefetchPage(router, `/c/${creatorHandle}`);
      }, 3000);
  }, [active, showImages, reel.restaurant.slug, creatorHandle, router]);

  const peeked = useRef(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || active) {
      peeked.current = false;
      return;
    }
    if (peek && !paused) {
      peeked.current = true;
      v.muted = true;
      void v.play().catch(() => {});
    } else if (peeked.current) {
      peeked.current = false;
      v.pause();
      v.currentTime = 0;
    }
  }, [peek, active, paused, mounted, near]);

  // While on screen: tell the feed whether the picture is moving, so other reels wait while it isn't.
  useEffect(() => {
    const v = videoRef.current;
    if (!onPlayingChange) return;
    if (!v || failed) return void onPlayingChange(true); // nothing to wait for
    let last = v.currentTime;
    const moving = () => {
      if (v.currentTime === last) return;
      last = v.currentTime;
      onPlayingChange(true);
    };
    const stuck = () => onPlayingChange(false);
    v.addEventListener("timeupdate", moving);
    v.addEventListener("waiting", stuck);
    return () => {
      v.removeEventListener("timeupdate", moving);
      v.removeEventListener("waiting", stuck);
    };
  }, [onPlayingChange, videoEl, failed]);

  // Tell the feed once this reel has its first ~2 s, so the next one in the queue can start loading.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !near) return;
    const check = () => {
      for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= 0.5 && v.buffered.end(i) >= Math.min(2, (v.duration || 2) - 0.1)) return onBuffered(reel.id);
    };
    check();
    v.addEventListener("progress", check);
    v.addEventListener("canplaythrough", check);
    return () => {
      v.removeEventListener("progress", check);
      v.removeEventListener("canplaythrough", check);
    };
  }, [near, mounted, reel.id, onBuffered]);

  // Normal speed again whenever the reel stops being the one on screen (the <video> elements are
  // pooled and reused by other reels) or the video element changes.
  useEffect(() => {
    if (active) return;
    endHold();
    if (videoRef.current) videoRef.current.playbackRate = 1;
  }, [active, mounted]);

  // Lock screen / notification "Now Playing": dish and restaurant with the full-orange numnum icon
  // (without this, phones fall back to a site icon and the page title).
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: reel.item.name,
      artist: reel.restaurant.name,
      album: "numnum",
      artwork: [
        { src: "/icons/v2/icon-192.png?v=4", sizes: "192x192", type: "image/png" },
        { src: "/icons/v2/icon-512.png?v=4", sizes: "512x512", type: "image/png" },
      ],
    });
  }, [active, reel.item.name, reel.restaurant.name]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);

  // Qualified view: accumulate actual playing time while visible
  function onTimeUpdate() {
    const v = videoRef.current;
    if (!v || !active || v.paused) {
      lastTick.current = null;
      return;
    }
    const now = performance.now();
    if (lastTick.current !== null) watched.current += Math.min(1000, now - lastTick.current);
    lastTick.current = now;
    if (!viewSent.current && watched.current >= minViewMs && document.visibilityState === "visible") {
      viewSent.current = true;
      void fetch(`/api/reels/${reel.id}/view`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ watchMs: Math.round(watched.current) }), keepalive: true }).catch(() => {});
      adEvent(reel.adId, "view");
    }
    if (reel.adId && !adDone.current && v.duration && v.currentTime >= v.duration - 0.6) {
      adDone.current = true;
      adEvent(reel.adId, "complete");
    }
  }

  const HOLD_MS = 300; // a press this long on an edge = 2x
  const EDGE = 0.25; // left and right quarter of the reel

  function startHold(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - box.left) / box.width;
    if (rel > EDGE && rel < 1 - EDGE) return;
    endHold();
    hold.current.x = e.clientX;
    hold.current.y = e.clientY;
    hold.current.timer = window.setTimeout(() => {
      hold.current.timer = null;
      const v = videoRef.current;
      if (!v || !active || paused) return;
      hold.current.on = true;
      v.playbackRate = 2;
      setFast(true);
    }, HOLD_MS);
  }

  function moveHold(e: React.PointerEvent) {
    // A finger that moves is scrolling to the next reel, not holding.
    if (hold.current.timer != null && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 10) endHold();
  }

  function endHold() {
    if (hold.current.timer != null) window.clearTimeout(hold.current.timer);
    hold.current.timer = null;
    if (hold.current.on) {
      hold.current.on = false;
      hold.current.until = Date.now() + 400; // the release isn't also a tap (pause / like)
      if (videoRef.current) videoRef.current.playbackRate = 1;
    }
    setFast(false);
  }

  function onTap() {
    // Releasing a 2x hold isn't a tap.
    if (Date.now() < hold.current.until) return;
    // The tap that just turned sound on shouldn't also pause the reel.
    if (justUnlocked()) return;
    const now = Date.now();
    if (now - lastTap.current < 280) {
      // double tap = like (guests get the log-in sheet instead, without the heart burst)
      if (!reel.liked) onLike();
      if (loggedIn) {
        setLikeAnim(true);
        setTimeout(() => setLikeAnim(false), 600);
      }
      lastTap.current = 0;
      return;
    }
    lastTap.current = now;
    setTimeout(() => {
      if (lastTap.current === now) setPaused((p) => !p);
    }, 290);
  }

  const showVideo = mounted && near && reel.videoUrl && !failed;

  return (
    <section data-index={index} data-active={active} className="relative h-feed w-full snap-start snap-always overflow-hidden bg-black lg:flex lg:items-center lg:justify-center lg:bg-[#0f0d0c]" aria-label={t("{dish} by {restaurant}", { dish: reel.item.name, restaurant: reel.restaurant.name })}>
      {/* Desktop: the video plays in a centered 9:16 column. */}
      <div className="relative h-full w-full overflow-hidden lg:aspect-[9/16] lg:h-[calc(100%-2.5rem)] lg:w-auto lg:rounded-3xl">
      {/* poster always rendered underneath to avoid black frames */}
      {reel.posterUrl && showImages && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={reel.posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" loading={active || index < 2 ? "eager" : "lazy"} fetchPriority={active ? "high" : "low"} />
      )}
      {showVideo && (
        <HlsVideo
          ref={bindVideo}
          element={pooledVideo(index, videoSrc)}
          className="absolute inset-0 h-full w-full object-cover"
          src={videoSrc!}
          onFatal={failOver}
          poster={reel.posterUrl ?? undefined}
          muted={muted}
          loop
          playsInline
          preload={preloadFull ? "auto" : "metadata"}
          deepBuffer={deepBuffer}
          onTimeUpdate={onTimeUpdate}
          onWaiting={() => waiting(true)}
          onPlaying={() => {
            waiting(false);
            lastTick.current = performance.now();
          }}
          onPause={() => (lastTick.current = null)}
          onError={failOver}
        />
      )}
      <button
        className="absolute inset-0 z-[1] h-full w-full select-none [-webkit-touch-callout:none]"
        onClick={onTap}
        onPointerDown={startHold}
        onPointerMove={moveHold}
        onPointerUp={endHold}
        onPointerCancel={endHold}
        onPointerLeave={endHold}
        // A long press would open the phone's "save / share" menu instead of speeding up.
        onContextMenu={(e) => e.preventDefault()}
        aria-label={paused ? t("Play") : t("Pause")}
      />
      {/* Below the top bar (logo, tabs, location, sound). */}
      {fast && (
        <div className="pointer-events-none absolute left-1/2 z-[3] flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/55 px-3 py-1.5 text-sm font-bold text-white backdrop-blur" style={{ top: "calc(var(--safe-top) + 112px)" }} role="status" aria-label={t("Playing at 2x speed")}>
          2× <FastForward className="h-4 w-4 fill-white rtl:-scale-x-100" />
        </div>
      )}

      {active && buffering && !paused && (
        <div className="pointer-events-none absolute inset-0 z-[2] grid place-items-center">
          <Loader2 className="h-10 w-10 animate-spin text-white/80" />
        </div>
      )}
      {paused && !failed && (
        <div className="pointer-events-none absolute inset-0 z-[2] grid place-items-center">
          <Play className="h-16 w-16 fill-white/90 text-white/90 drop-shadow-lg" />
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 z-[2] grid place-items-center bg-black/40">
          <button
            className="flex flex-col items-center gap-2 text-sm font-semibold"
            onClick={() => {
              setFailed(false);
              waiting(false);
            }}
          >
            <RotateCcw className="h-8 w-8" />
            {t("Video unavailable · Tap to retry")}
          </button>
        </div>
      )}
      {likeAnim && (
        <div className="pointer-events-none absolute inset-0 z-[3] grid place-items-center">
          <Heart className="h-28 w-28 animate-pop fill-brand-500 text-brand-500 drop-shadow-xl" />
        </div>
      )}

      {/* gradient for legibility */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-3/4 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />

      {/* Right action rail */}
      <div className="absolute end-2 z-10 flex flex-col items-center gap-4" style={{ bottom: "calc(var(--feed-bottom) + 20px)" }}>
        <Link prefetch={false} href={`/r/${reel.restaurant.slug}`} onClick={(e) => openRestaurant(e, reel.restaurant.slug, onRestaurant, router)} className="relative mb-1" aria-label={t("Open {name}", { name: reel.restaurant.name })}>
          <span className="block h-12 w-12 overflow-hidden rounded-full border-2 border-white bg-white">
            {reel.restaurant.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              showImages && <img src={reel.restaurant.logoUrl} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="grid h-full w-full place-items-center bg-brand-500 text-lg font-black">{reel.restaurant.name[0]}</span>
            )}
          </span>
        </Link>
        {/* TikTok-style follow: + under the restaurant's picture; turns into a check once followed. */}
        {reel.mine ? null : !following ? (
          <button onClick={onFollow} className="-mt-4 mb-1 grid h-6 w-6 place-items-center rounded-full bg-brand-500 shadow-md ring-2 ring-black/20 active:scale-90" aria-label={t("Follow {name}", { name: reel.restaurant.name })} data-testid="follow-button">
            <Plus className="h-4 w-4" strokeWidth={3} />
          </button>
        ) : justFollowed ? (
          <span className="-mt-4 mb-1 grid h-6 w-6 place-items-center rounded-full bg-white text-brand-600 shadow-md" aria-label={t("Following")}>
            <Check className="h-4 w-4" strokeWidth={3} />
          </span>
        ) : null}
        <RailButton onClick={onLike} label={compactNumber(reel.likeCount)} aria={reel.liked ? t("Unlike") : t("Like")}>
          <Heart className={cn("h-8 w-8 drop-shadow", reel.liked ? "fill-brand-500 text-brand-500" : "fill-white/10")} />
        </RailButton>
        <RailButton onClick={onSave} label={reel.saved ? t("Saved") : t("Save")} aria={reel.saved ? t("Unsave") : t("Save")}>
          <Bookmark className={cn("h-7 w-7 drop-shadow", reel.saved ? "fill-amber-400 text-amber-400" : "fill-white/10")} />
        </RailButton>
        <RailButton onClick={onShare} label={reel.shareCount ? compactNumber(reel.shareCount) : t("Share")} aria={t("Share")}>
          <Send className="h-7 w-7 drop-shadow" />
        </RailButton>
        <div className="flex flex-col items-center text-[11px] font-semibold text-shadow">
          <Eye className="h-6 w-6 drop-shadow" />
          {compactNumber(reel.viewCount)}
        </div>
        <ReportButton rail targetType="REEL" targetId={reel.id} label="Report this reel" next={`/reel/${reel.id}`} block={{ target: { restaurantId: reel.restaurant.id }, name: reel.restaurant.name }} />
      </div>

      {/* Info + order (pointer-events-none on the full-width panel so it never covers the action rail) */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pe-20 *:pointer-events-auto" style={{ paddingBottom: "calc(var(--feed-bottom) + 14px)" }}>
        {reel.adId ? (
          <span className="mb-2 inline-block rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-extrabold text-ink" data-testid="reel-ad-label">{t("Ad")}</span>
        ) : reel.sponsored && <span className="mb-2 inline-block rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider backdrop-blur">{t("Sponsored")}</span>}
        {/* A food creator's reel: who posted it first, then the restaurant whose dish it is. */}
        {reel.creator && (
          <Link prefetch={false} href={`/c/${reel.creator.handle}`} className="mb-1.5 flex w-fit max-w-full items-center gap-2 text-shadow" data-testid="reel-creator">
            <span className="grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded-full bg-brand-500 text-xs font-black ring-2 ring-white/80">
              {reel.creator.avatarUrl && showImages ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={reel.creator.avatarUrl} alt="" className="h-full w-full object-cover" />
              ) : (
                reel.creator.name[0]
              )}
            </span>
            <span className="truncate text-[15px] font-bold" dir="ltr">
              @{reel.creator.handle}
            </span>
            {reel.creator.verified && <VerifiedBadge />}
            <span className="shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide backdrop-blur">{t("Creator")}</span>
          </Link>
        )}
        {reel.paidPartnership && <span className="mb-1.5 inline-block rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider backdrop-blur" data-testid="paid-label">{t("Paid partnership")}</span>}
        <Link prefetch={false} href={`/r/${reel.restaurant.slug}`} onClick={(e) => openRestaurant(e, reel.restaurant.slug, onRestaurant, router)} className="flex items-center gap-1.5 text-[15px] font-bold text-shadow">
          {reel.restaurant.name}
          {reel.restaurant.verified && <VerifiedBadge />}
          {!reel.restaurant.orderingEnabled && <span className="ms-1 shrink-0 rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide" data-testid="reel-closed">{t("Closed now")}</span>}
        </Link>
        {reel.restaurant.location && (
          <div className="mt-0.5 flex items-center gap-1 text-xs text-white/80 text-shadow">
            <MapPin className="h-3.5 w-3.5" />
            {reel.restaurant.location}
            {reel.restaurant.distanceKm != null && <span>· {formatKm(reel.restaurant.distanceKm, locale)}</span>}
            {reel.restaurant.deliversToYou === false && <span className="rounded bg-white/20 px-1.5 text-[10px] font-bold uppercase">{t("Pickup only")}</span>}
          </div>
        )}
        <button onClick={onOpen} className="mt-2 block text-start">
          <div className="flex items-center gap-2">
            <span className="text-xl font-extrabold leading-tight text-shadow">{reel.item.name}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {reel.dealPriceCents != null ? (
              <>
                <span className="tabular text-lg font-extrabold text-brand-300 text-shadow">{formatMoney(reel.dealPriceCents, reel.item.currency)}{reel.item.perKg && <span className="text-sm"> / {t("kg")}</span>}</span>
                <s className="tabular text-sm font-semibold text-white/60">{formatMoney(reel.item.priceCents, reel.item.currency)}</s>
              </>
            ) : (
              <span className="tabular text-lg font-extrabold text-brand-300 text-shadow">{formatMoney(reel.item.priceCents, reel.item.currency)}{reel.item.perKg && <span className="text-sm"> / {t("kg")}</span>}</span>
            )}
            <RatingPill avg={reel.item.ratingAvg} count={reel.item.ratingCount} dark />
          </div>
        </button>
        {reel.deal && (
          // The restaurant's deal: badge, plus what it is in full ("20% off orders over $20").
          <button onClick={onOpen} className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1 text-xs font-extrabold text-white shadow-md shadow-emerald-900/30" data-testid="reel-deal">
            <BadgePercent className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{(() => { const d = dealText(reel.deal, reel.item.currency, reel.deal.onDish ? reel.item.name : null); return t(d.k, d.v); })()}</span>
          </button>
        )}
        {(reel.caption || reel.item.description) && <ReelCaption text={(reel.caption || reel.item.description)!} />}
        {reel.restaurant.orderingEnabled && reel.item.available ? (
          reel.item.preorderHours ? (
            // A dish ordered ahead: says so on the button, with how much notice it needs.
            <button onClick={onOpen} className="mt-3 flex h-12 w-full flex-col items-center justify-center rounded-2xl bg-brand-500 leading-tight shadow-lg shadow-brand-500/40 active:scale-[0.98]" data-testid="reel-preorder">
              <span className="text-base font-bold">
                {t("Pre-order")} · {formatMoney(reel.dealPriceCents ?? reel.item.priceCents, reel.item.currency)}
                {reel.item.perKg && ` / ${t("kg")}`}
              </span>
              <span className="text-[11px] font-semibold opacity-90">{(() => { const n = noticeText(reel.item.preorderHours); return t("Ready in {time}", { time: t(n.k, n.v) }); })()}</span>
            </button>
          ) : (
            <button onClick={onOpen} className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand-500 text-base font-bold shadow-lg shadow-brand-500/40 active:scale-[0.98]">
              {t("Order")} · {formatMoney(reel.dealPriceCents ?? reel.item.priceCents, reel.item.currency)}
              {reel.item.perKg && ` / ${t("kg")}`}
            </button>
          )
        ) : (
          <button onClick={onOpen} className="mt-3 flex h-12 w-full items-center justify-center rounded-2xl bg-white/15 text-sm font-bold backdrop-blur">
            {!reel.restaurant.orderingEnabled ? `${t("Closed now")} · ${t("View dish")}` : reel.item.available ? t("View dish") : t("Currently unavailable")}
          </button>
        )}
      </div>
      </div>
    </section>
  );
});

/** Like Instagram: one line ending in "… more"; tap to read it all, "less" folds it back. */
function ReelCaption({ text }: { text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setLong(el.scrollWidth > el.clientWidth + 1 || text.includes("\n"));
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  if (open)
    return (
      <div className="mt-1.5 max-h-[38vh] overflow-y-auto overscroll-contain pb-1">
        <p className="whitespace-pre-line break-words text-sm text-white/90 text-shadow" onClick={() => setOpen(false)}>
          {text}{" "}
          <button type="button" onClick={(e) => (e.stopPropagation(), setOpen(false))} className="font-semibold text-white">
            {t("less")}
          </button>
        </p>
      </div>
    );
  return (
    <div className="mt-1.5 flex min-w-0 items-baseline text-sm text-shadow">
      <span ref={ref} className="min-w-0 flex-1 truncate text-white/85" onClick={() => long && setOpen(true)}>
        {text.split("\n")[0]}
      </span>
      {long && (
        <button type="button" onClick={() => setOpen(true)} className="shrink-0 ps-1 font-semibold text-white">
          {t("more")}
        </button>
      )}
    </div>
  );
}

function RailButton({ children, label, onClick, aria }: { children: React.ReactNode; label: string; onClick: () => void; aria: string }) {
  return (
    <button onClick={onClick} className="flex flex-col items-center gap-0.5 text-[11px] font-semibold text-shadow active:scale-90" aria-label={aria}>
      {children}
      {label}
    </button>
  );
}


/** On desktop, the restaurant photo/name opens the side panel instead of leaving the reels. */
/**
 * The restaurant's photo or name on a reel. Opened from that restaurant's own page (its reels
 * grid), it goes back there instead of stacking another copy of the page, so Back never loops
 * between the reel and the restaurant. On a computer it opens the side panel.
 */
function openRestaurant(e: React.MouseEvent, slug: string, panel: () => void, router: { back: () => void; push: (href: string) => void }) {
  if (window.matchMedia("(min-width: 1024px)").matches) {
    e.preventDefault();
    return panel();
  }
  if (previousPage() === `/r/${slug}`) {
    e.preventDefault();
    goBack(router, `/r/${slug}`);
  }
}


type PanelMenu = { description: string | null; openNow: boolean | null; reelCount: number; sections: { id: string; name: string; items: { id: string; name: string; priceCents: number; currency: string; available: boolean; image: string | null }[] }[] };

/** Desktop right-hand panel (like the left sidebar): the current reel's restaurant and its menu. */
function RestaurantPanel({ reel, onClose, onItem }: { reel: FeedReel; onClose: () => void; onItem: (itemId: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const r = reel.restaurant;
  const [menu, setMenu] = useState<PanelMenu | null>(null);
  useEffect(() => {
    let cancelled = false;
    setMenu(null);
    fetch(`/api/restaurants/${r.id}/menu`)
      .then((res) => (res.ok ? res.json() : null))
      .then((m) => !cancelled && setMenu(m))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [r.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside className="fixed inset-y-0 end-0 z-40 hidden w-[400px] animate-fade-in flex-col border-s border-black/5 bg-white text-ink lg:flex" aria-label={`${r.name} menu`}>
      <div className="relative aspect-[16/9] shrink-0 bg-gradient-to-br from-brand-100 to-brand-300">
        {r.coverUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={r.coverUrl} alt="" className="h-full w-full object-cover" />
        )}
        <button onClick={onClose} className="absolute end-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-black/45 text-white backdrop-blur hover:bg-black/60" aria-label={t("Close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="absolute bottom-3 start-4 h-16 w-16 overflow-hidden rounded-2xl border-[3px] border-white bg-white shadow-lg">
          {r.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.logoUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="grid h-full place-items-center bg-brand-500 text-2xl font-black text-white">{r.name[0]}</span>
          )}
        </span>
      </div>
      <div className="no-scrollbar flex-1 overflow-y-auto">
        <div className="px-5 pb-4 pt-4">
          <div className="flex items-center gap-1.5 text-xl font-extrabold">
            {r.name}
            {r.verified && <VerifiedBadge />}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
            <RatingPill avg={r.ratingAvg} count={r.ratingCount} />
            {r.cuisine && <span>{r.cuisine}</span>}
            {r.location && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {r.location}
              </span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 text-sm">
            {menu?.openNow != null && <span className={cn("font-semibold", menu.openNow ? "text-emerald-700" : "text-ink-muted")}>{menu.openNow ? t("Open now") : t("Closed")}</span>}
            {r.deliversToYou === true && <span className="font-semibold text-emerald-700">{t("Delivers to you")}{r.distanceKm != null ? ` · ${formatKm(r.distanceKm, locale)}` : ""}</span>}
            {r.deliversToYou === false && <span className="text-ink-muted">{t("Pickup only for your location")}</span>}
            {r.avgPrepMinutes > 0 && <span className="text-ink-muted">{t("{a}–{b} mins", { a: r.avgPrepMinutes, b: r.avgPrepMinutes + 15 })}</span>}
          </div>
          {menu?.description && <p className="mt-3 text-sm text-ink-soft">{menu.description}</p>}
          <Link prefetch href={`/r/${r.slug}`} className="mt-4 flex h-11 items-center justify-center gap-2 rounded-xl bg-ink text-sm font-bold text-white shadow-sm transition hover:bg-ink/85 active:scale-[0.99]" data-testid="open-restaurant-page">
            <Store className="h-4 w-4" />
            {t("Open restaurant page")}
            <ChevronRight className="h-4 w-4 rtl:rotate-180" />
          </Link>
        </div>
        <div className="border-t border-black/5 px-5 pb-8 pt-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-ink-muted">{t("Menu")}</h3>
          {!menu && (
            <div className="grid h-32 place-items-center">
              <Loader2 className="h-6 w-6 animate-spin text-ink-muted" />
            </div>
          )}
          {menu?.sections.map((s) => (
            <section key={s.id} className="mt-4">
              <h4 className="mb-2 font-extrabold">{s.name}</h4>
              <div className="space-y-1">
                {s.items.map((i) => (
                  <button key={i.id} onClick={() => onItem(i.id)} disabled={!i.available} className={cn("flex w-full items-center gap-3 rounded-xl p-2 text-start transition hover:bg-black/5 disabled:opacity-50", i.id === reel.item.id && "bg-brand-50 ring-1 ring-brand-200")}>
                    <span className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-black/5">
                      {i.image && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={i.image} alt="" className="h-full w-full object-cover" loading="lazy" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{i.name}</span>
                      <span className="tabular text-sm font-extrabold text-brand-600">{formatMoney(i.priceCents, i.currency)}</span>
                      {i.id === reel.item.id && <span className="ms-2 text-xs font-semibold text-brand-600">{t("In this reel")}</span>}
                    </span>
                    {i.available && (
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-500 text-white">
                        <Plus className="h-4 w-4" />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </aside>
  );
}
