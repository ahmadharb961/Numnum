"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Volume2, VolumeX, X } from "lucide-react";
import { HlsVideo } from "@/components/hls-video";
import { adEvent } from "@/lib/ad-events";
import { setAdHold } from "@/lib/ad-hold";
import { formatMoney } from "@/lib/money";
import { useT } from "@/i18n/client";

type Ad = {
  id: string;
  videoUrl: string;
  posterUrl: string | null;
  restaurant: { id: string; slug: string; name: string; logoUrl: string | null };
  item: { id: string; name: string; priceCents: number; currency: string } | null;
};

const SHOW_SECONDS = 10;
const SKIP_AFTER = 3;

function store(get: "local" | "session") {
  try {
    return get === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The opening ad: full screen when numnum opens, "Ad" in the top-right corner, skippable after
 * 3 seconds, closes by itself after 10. Never on someone's very first open, at most once a day,
 * and only when the app opens (not when coming back to Home).
 */
export function OpeningAd() {
  const t = useT();
  const router = useRouter();
  const [ad, setAd] = useState<Ad | null>(null);
  const [left, setLeft] = useState(SHOW_SECONDS);
  const [muted, setMuted] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const video = useRef<HTMLVideoElement | null>(null);
  const counted = useRef({ view: false, complete: false });

  useEffect(() => {
    const local = store("local");
    const session = store("session");
    if (!local || !session || session.getItem("nn_open_ad_checked")) return;
    session.setItem("nn_open_ad_checked", "1");
    if (!local.getItem("nn_opened_before")) {
      local.setItem("nn_opened_before", "1"); // very first open: no ad
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    if (local.getItem("nn_open_ad_day") === today) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500); // never keep the feed waiting for an ad
    fetch("/api/ads/open", { signal: ctl.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ad: Ad | null } | null) => {
        if (!d?.ad) return;
        local.setItem("nn_open_ad_day", today);
        setAdHold(true);
        setAd(d.ad);
      })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
    return () => ctl.abort();
  }, []);

  function close() {
    setAd(null);
    setAdHold(false);
  }

  // Countdown: skippable after 3 s, closes at 10 s.
  useEffect(() => {
    if (!ad) return;
    const started = Date.now();
    const i = setInterval(() => {
      const l = Math.max(0, SHOW_SECONDS - Math.floor((Date.now() - started) / 1000));
      setLeft(l);
      if (l === 0) {
        if (!counted.current.complete) {
          counted.current.complete = true;
          adEvent(ad.id, "complete");
        }
        close();
      }
    }, 250);
    return () => clearInterval(i);
  }, [ad]);

  // Play with sound; where the phone blocks sound before a tap, play muted with "Tap for sound".
  useEffect(() => {
    const v = video.current;
    if (!ad || !v) return;
    v.muted = false;
    v.play().catch(() => {
      v.muted = true;
      setMuted(true);
      setSoundBlocked(true);
      void v.play().catch(() => {});
    });
  }, [ad]);

  if (!ad) return null;
  const skippable = SHOW_SECONDS - left >= SKIP_AFTER;

  return (
    <div className="fixed inset-0 z-[100] bg-black text-white" role="dialog" aria-modal="true" aria-label={t("Ad")} data-testid="opening-ad">
      <HlsVideo
        ref={video}
        src={ad.videoUrl}
        poster={ad.posterUrl ?? undefined}
        playsInline
        autoPlay
        muted={muted}
        preload="auto"
        className="absolute inset-0 h-full w-full object-cover"
        onPlaying={() => {
          if (!counted.current.view) {
            counted.current.view = true;
            adEvent(ad.id, "view");
          }
        }}
        onEnded={() => {
          if (!counted.current.complete) {
            counted.current.complete = true;
            adEvent(ad.id, "complete");
          }
          close();
        }}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/60 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/80 to-transparent" />

      {/* Top: sound on the left, "Ad" and skip on the right. */}
      <div className="absolute inset-x-3 flex items-center justify-between" style={{ top: "calc(var(--safe-top, 0px) + 12px)" }}>
        <button
          type="button"
          onClick={() => {
            const v = video.current;
            const next = !muted;
            setMuted(next);
            setSoundBlocked(false);
            if (v) {
              v.muted = next;
              void v.play().catch(() => {});
            }
          }}
          className="flex h-10 items-center gap-1.5 rounded-full bg-black/45 px-3 text-sm font-bold backdrop-blur"
          aria-label={muted ? t("Tap for sound") : t("Mute")}
          data-testid="opening-ad-sound"
        >
          {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          {soundBlocked && <span>{t("Tap for sound")}</span>}
        </button>
        <div className="flex items-center gap-2">
          <span className="rounded bg-white/90 px-2 py-0.5 text-xs font-extrabold text-ink" data-testid="opening-ad-label">{t("Ad")}</span>
          <button
            type="button"
            disabled={!skippable}
            onClick={close}
            className="flex h-10 items-center gap-1 rounded-full bg-black/45 px-3 text-sm font-bold backdrop-blur disabled:opacity-80"
            data-testid="opening-ad-skip"
          >
            {skippable ? (
              <>
                {t("Skip")} <X className="h-4 w-4" />
              </>
            ) : (
              t("Skip in {n}", { n: SKIP_AFTER - (SHOW_SECONDS - left) })
            )}
          </button>
        </div>
      </div>

      {/* Bottom: who, what, and Order now. */}
      <div className="absolute inset-x-4" style={{ bottom: "calc(var(--safe-bottom, 0px) + 24px)" }}>
        <div className="mb-3 flex items-center gap-2.5">
          {ad.restaurant.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={ad.restaurant.logoUrl} alt="" className="h-10 w-10 rounded-full border-2 border-white object-cover" />
          )}
          <div className="min-w-0">
            <p className="truncate text-base font-extrabold">{ad.restaurant.name}</p>
            {ad.item && (
              <p className="truncate text-sm text-white/85">
                {ad.item.name} · {formatMoney(ad.item.priceCents, ad.item.currency)}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            adEvent(ad.id, "tap");
            close();
            router.push(ad.item ? `/item/${ad.item.id}` : `/r/${ad.restaurant.slug}`);
          }}
          className="flex h-14 w-full items-center justify-center rounded-2xl bg-brand-500 text-lg font-extrabold shadow-lg shadow-brand-500/40 active:scale-[0.98]"
          data-testid="opening-ad-order"
        >
          {t("Order now")}
        </button>
        {/* Time left */}
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-white/25">
          <div className="h-full bg-white transition-[width] duration-300 ease-linear" style={{ width: `${((SHOW_SECONDS - left) / SHOW_SECONDS) * 100}%` }} />
        </div>
      </div>
    </div>
  );
}
