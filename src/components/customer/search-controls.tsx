"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Flame, History, Loader2, Mic, Search, SlidersHorizontal, X } from "lucide-react";
import { VoiceSearch } from "./voice-search";
import { smartFiltersToParams, type SmartFilters } from "@/lib/smart-search";
import Link from "@/components/link";
import { cn } from "@/lib/utils";
import { Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { LocationChip } from "./location-picker";
import { setCounts, setQuery, setSearching, useCounts, useQuery, useSearching } from "./search-state";
import { useLocale, useT } from "@/i18n/client";
import { localName } from "@/i18n/core";

type Facets = { categories: { slug: string; name: string; nameAr?: string | null; emoji: string | null }[]; areas: string[]; cuisines: string[] };

const RECENT = "nn-recent-searches";
export function recentSearches(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    return [];
  }
}
/** Remembers a search the person acted on (opened a result), newest first. */
export function rememberSearch(q: string) {
  const t = q.trim();
  if (t.length < 2) return;
  try {
    localStorage.setItem(RECENT, JSON.stringify([t, ...recentSearches().filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, 6)));
  } catch {}
}

export function SearchControls({ facets, locationLabel, voice = null }: { facets: Facets; locationLabel: string | null; voice?: { transcribe: boolean } | null }) {
  const t = useT();
  const locale = useLocale();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get("q") ?? "");
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const counts = useCounts();
  const busy = useSearching();
  const type = sp.get("type") ?? "dishes";
  const [said, setSaid] = useState<string | null>(null);

  // Results fetch themselves from /api/search; the URL only follows along (for back and sharing).
  const go = (next: URLSearchParams) => window.history.replaceState(null, "", `${pathname}${next.size ? `?${next}` : ""}`);
  // Read the live URL (not the last render's): typing and tab taps update it independently.
  const setParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    next.delete("page");
    go(next);
  };

  // Results for all three tabs are already on the page: switch instantly via the URL only.
  const setTab = (t: string) => {
    const next = new URLSearchParams(window.location.search);
    if (t === "dishes") next.delete("type");
    else next.set("type", t);
    window.history.replaceState(null, "", `${pathname}?${next.toString()}`);
  };

  const type_ = (v: string) => {
    setQ(v);
    setQuery(v);
  };
  // Voice search: the spoken sentence replaces the search text, the tab and every filter.
  const applyVoice = (f: SmartFilters, sentence: string) => {
    type_(f.q ?? "");
    setParams({ ...smartFiltersToParams(f), verified: null, available: null, minItemRating: null });
    setSaid(sentence);
  };
  const clearVoice = () => {
    type_("");
    setParams({ q: null, type: null, category: null, cuisine: null, area: null, minPrice: null, maxPrice: null, delivery: null, pickup: null, minRating: null });
    setSaid(null);
  };
  useEffect(() => setQuery(q), []); // eslint-disable-line react-hooks/exhaustive-deps
  // The results can change the search too (tapping "All Pizza" clears the text).
  const storeQ = useQuery();
  const synced = useRef(false);
  useEffect(() => {
    if (!synced.current) {
      synced.current = true;
      return;
    }
    if (storeQ !== q) setQ(storeQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeQ]);
  useEffect(() => {
    const t = setTimeout(() => {
      if ((sp.get("q") ?? "") !== q.trim()) setParams({ q: q.trim() || null });
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(
    () => () => {
      setSearching(false);
      setCounts(null);
      setQuery("");
    },
    [],
  );

  const activeFilters = ["minPrice", "maxPrice", "cuisine", "area", "delivery", "pickup", "verified", "available", "minRating", "minItemRating"].filter((k) => sp.get(k)).length;
  const showRecent = focused && !q && recent.length > 0;

  return (
    <div className="sticky top-0 z-30 bg-cream/95 pb-2 backdrop-blur-xl" style={{ paddingTop: "calc(var(--safe-top) + 10px)" }}>
      <div className="container-wide">
        <div className="mb-2 lg:hidden">
          <LocationChip label={locationLabel} />
        </div>
        <div className="flex gap-2">
          <label className="relative flex-1">
            {/* The holder centers the icon; the icon itself only spins (a spin replaces any position shift on it). */}
            <span className="pointer-events-none absolute inset-y-0 start-3.5 grid place-items-center">
              {busy ? <Loader2 className="h-5 w-5 animate-spin text-brand-500" aria-label={t("Searching")} /> : <Search className="h-5 w-5 text-ink-muted" />}
            </span>
            <input
              value={q}
              onChange={(e) => type_(e.target.value)}
              onFocus={() => (setFocused(true), setRecent(recentSearches()))}
              onBlur={(e) => {
                const el = e.currentTarget;
                // Delay so a tap on a "Recent" chip lands first; stay open if focus came back.
                setTimeout(() => setFocused(document.activeElement === el), 150);
              }}
              onKeyDown={(e) => e.key === "Enter" && (e.currentTarget.blur(), rememberSearch(q))}
              placeholder={t("Search food or restaurants")}
              className="input ps-11 pe-10"
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label={t("Search")}
            />
            {q && (
              <button onClick={() => type_("")} className="absolute end-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full" aria-label={t("Clear search")}>
                <X className="h-4 w-4" />
              </button>
            )}
          </label>
          {voice && <VoiceSearch onFilters={applyVoice} transcribe={voice.transcribe} />}
          <button onClick={() => setOpen(true)} className="relative grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-black/10 bg-white" aria-label={t("Filters")}>
            <SlidersHorizontal className="h-5 w-5" />
            {activeFilters > 0 && <span className="absolute -end-1 -top-1 grid h-5 w-5 place-items-center rounded-full bg-brand-500 text-[10px] font-bold text-white">{activeFilters}</span>}
          </button>
        </div>
        {said && (
          <div className="mt-2 flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800" data-testid="voice-said">
            <Mic className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate" dir="auto">“{said}”</span>
            <button onClick={clearVoice} className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white/70" aria-label={t("Clear search")}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {showRecent && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-ink-muted">{t("Recent")}</span>
            {recent.map((r) => (
              <button key={r} onMouseDown={(e) => e.preventDefault()} onClick={() => type_(r)} className="chip h-8 text-xs">
                <History className="h-3.5 w-3.5" /> {r}
              </button>
            ))}
          </div>
        )}
        <div className="mt-3 grid grid-cols-4 rounded-xl bg-black/5 p-1 text-[13px] font-semibold sm:text-sm">
          {(["dishes", "reels", "restaurants", "creators"] as const).map((k) => (
            <button key={k} onClick={() => setTab(k)} className={cn("h-9 min-w-0 truncate rounded-lg px-1 transition", type === k ? "bg-white shadow-sm" : "text-ink-muted")} data-testid={`search-tab-${k}`}>
              {t(k === "dishes" ? "Dishes" : k === "reels" ? "Reels" : k === "creators" ? "Creators" : "Restaurants")}
              {q.trim() && counts && <span className={cn("ms-1 tabular text-xs", type === k ? "text-brand-600" : "text-ink-muted/70")}>{counts[k] > 1000 ? "1000+" : counts[k]}</span>}
            </button>
          ))}
        </div>
        <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible px-4">
          <button onClick={() => setParams({ category: null })} className={cn("chip", !sp.get("category") && "chip-active")}>
            {t("All")}
          </button>
          {/* NumOffers first: restaurants with offers and deals right now. */}
          <Link href="/offers" prefetch className="chip shrink-0 border-brand-200 bg-brand-50 font-bold text-brand-700" data-testid="numoffers-chip">
            <Flame className="h-4 w-4" /> NumOffers
          </Link>
          {facets.categories.map((c) => (
            <button key={c.slug} onClick={() => setParams({ category: sp.get("category") === c.slug ? null : c.slug })} className={cn("chip", sp.get("category") === c.slug && "chip-active")}>
              {c.emoji} {localName(locale, c.name, c.nameAr)}
            </button>
          ))}
        </div>
      </div>
      {busy && (
        <div className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden bg-brand-100">
          <div className="h-full w-1/3 animate-[search-bar_1s_ease-in-out_infinite] rounded-full bg-brand-500" />
        </div>
      )}
      <FilterSheet open={open} onClose={() => setOpen(false)} facets={facets} current={sp} apply={(p) => { setParams(p); setOpen(false); }} />
    </div>
  );
}

function FilterSheet({ open, onClose, facets, current, apply }: { open: boolean; onClose: () => void; facets: Facets; current: URLSearchParams; apply: (p: Record<string, string | null>) => void }) {
  const t = useT();
  const [f, setF] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) setF(Object.fromEntries(current.entries()));
  }, [open, current]);
  const toggle = (k: string) => setF((p) => ({ ...p, [k]: p[k] === "1" ? "" : "1" }));
  const keys = ["minPrice", "maxPrice", "cuisine", "area", "delivery", "pickup", "verified", "available", "minRating", "minItemRating"];
  return (
    <Sheet open={open} onClose={onClose} title="Filters">
      <div className="space-y-5 p-5">
        <div>
          <div className="label">{t("Price range (USD)")}</div>
          <div className="flex items-center gap-2">
            <input className="input" inputMode="decimal" placeholder={t("Min")} value={f.minPrice ?? ""} onChange={(e) => setF({ ...f, minPrice: e.target.value })} />
            <span className="text-ink-muted">–</span>
            <input className="input" inputMode="decimal" placeholder={t("Max")} value={f.maxPrice ?? ""} onChange={(e) => setF({ ...f, maxPrice: e.target.value })} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">{t("Cuisine")}</label>
            <select className="input" value={f.cuisine ?? ""} onChange={(e) => setF({ ...f, cuisine: e.target.value })}>
              <option value="">{t("Any")}</option>
              {facets.cuisines.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">{t("Area")}</label>
            <select className="input" value={f.area ?? ""} onChange={(e) => setF({ ...f, area: e.target.value })}>
              <option value="">{t("Anywhere")}</option>
              {facets.areas.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {[
            ["delivery", "Delivers to me"],
            ["pickup", "Pickup"],
            ["verified", "Verified restaurants"],
            ["available", "Available now"],
          ].map(([k, label]) => (
            <button key={k} type="button" onClick={() => toggle(k)} className={cn("chip", f[k] === "1" && "chip-active")}>
              {t(label)}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">{t("Restaurant rating")}</label>
            <select className="input" value={f.minRating ?? ""} onChange={(e) => setF({ ...f, minRating: e.target.value })}>
              <option value="">{t("Any")}</option>
              <option value="3">{t("3★ & up")}</option>
              <option value="4">{t("4★ & up")}</option>
              <option value="4.5">{t("4.5★ & up")}</option>
            </select>
          </div>
          <div>
            <label className="label">{t("Dish rating")}</label>
            <select className="input" value={f.minItemRating ?? ""} onChange={(e) => setF({ ...f, minItemRating: e.target.value })}>
              <option value="">{t("Any")}</option>
              <option value="3">{t("3★ & up")}</option>
              <option value="4">{t("4★ & up")}</option>
              <option value="4.5">{t("4.5★ & up")}</option>
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 pt-2">
          <Button variant="outline" onClick={() => apply(Object.fromEntries(keys.map((k) => [k, null])))}>
            {t("Reset")}
          </Button>
          <Button onClick={() => apply(Object.fromEntries(keys.map((k) => [k, f[k] || null])))}>{t("Show results")}</Button>
        </div>
      </div>
    </Sheet>
  );
}
