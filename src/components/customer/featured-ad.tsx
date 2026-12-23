"use client";

import { useEffect } from "react";
import Link from "@/components/link";
import { Star } from "lucide-react";
import { adEvent } from "@/lib/ad-events";
import { useT } from "@/i18n/client";

export type FeaturedAd = {
  id: string;
  restaurant: { id: string; slug: string; name: string; logoUrl: string | null; coverUrl: string | null; cuisine: string | null; area: string | null; city: string | null; ratingAvg: number; ratingCount: number };
};

/** The featured restaurant (a paid ad) at the top of the Restaurants tab. */
export function FeaturedAdCard({ ad }: { ad: FeaturedAd }) {
  const t = useT();
  const r = ad.restaurant;
  useEffect(() => {
    try {
      const k = `nn_feat_${ad.id}`;
      if (sessionStorage.getItem(k)) return;
      sessionStorage.setItem(k, "1");
    } catch {}
    adEvent(ad.id, "view");
  }, [ad.id]);
  const place = [r.area, r.city].filter(Boolean).join(", ");
  return (
    <Link href={`/r/${r.slug}`} onClick={() => adEvent(ad.id, "tap")} className="relative block overflow-hidden rounded-2xl bg-ink text-white shadow-lg active:scale-[0.99]" data-testid="featured-ad">
      {r.coverUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={r.coverUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-70" />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/10" />
      <div className="relative flex min-h-[150px] flex-col justify-between p-4">
        <div className="flex items-start justify-between">
          <span className="rounded-full bg-brand-500 px-2.5 py-1 text-xs font-extrabold">⭐ {t("Featured")}</span>
          <span className="rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-extrabold text-ink">{t("Ad")}</span>
        </div>
        <div className="mt-6 flex items-center gap-3">
          {r.logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.logoUrl} alt="" className="h-12 w-12 shrink-0 rounded-full border-2 border-white object-cover" />
          )}
          <div className="min-w-0">
            <p className="truncate text-lg font-black leading-tight">{r.name}</p>
            <p className="flex items-center gap-1.5 truncate text-sm text-white/85">
              {r.ratingCount > 0 && (
                <span className="inline-flex items-center gap-0.5 font-bold">
                  <Star className="h-3.5 w-3.5 fill-current text-amber-400" /> {r.ratingAvg.toFixed(1)}
                </span>
              )}
              <span className="truncate">{[r.cuisine, place].filter(Boolean).join(" · ")}</span>
            </p>
          </div>
        </div>
      </div>
    </Link>
  );
}
