"use client";

import Link from "@/components/link";
import { useEffect, useRef, useState } from "react";
import { ItemSheet, prefetchItem } from "./item-sheet";
import { Eye, MapPin, Play, Timer } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { compactNumber, cn } from "@/lib/utils";
import { RatingPill, VerifiedBadge, Badge } from "@/components/ui/misc";
import { isOpenAt, type OpeningHours } from "@/lib/hours";
import { useNow } from "@/lib/use-now";
import { formatKm } from "@/lib/geo";
import { useLocale, useT } from "@/i18n/client";

export function DishCard({ item }: { item: { id: string; name: string; description: string | null; priceCents: number; currency: string; ratingAvg: number; ratingCount: number; available: boolean; image: { url: string; thumbUrl: string | null } | null; restaurant?: { slug: string; displayName: string; verificationStatus: string } } }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLAnchorElement>(null);
  // Dishes on screen load in the background, so tapping one opens its sheet instantly
  // (the link still works for a new tab, long-press or search engines).
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        prefetchItem(item.id);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [item.id]);
  return (
    <>
    <Link
      ref={ref}
      href={`/item/${item.id}`}
      prefetch={false}
      onPointerDown={() => prefetchItem(item.id)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        setOpen(true);
      }}
      className="card flex gap-3 p-2.5 active:scale-[0.99]"
    >
      <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl bg-black/5">
        {item.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.image.thumbUrl ?? item.image.url} alt={item.name} className="h-full w-full object-cover" loading="lazy" />
        ) : (
          <div className="grid h-full place-items-center text-3xl">🍽️</div>
        )}
        {!item.available && <div className="absolute inset-0 grid place-items-center bg-white/70 text-[11px] font-bold text-ink-soft">{t("Unavailable")}</div>}
      </div>
      <div className="min-w-0 flex-1 py-0.5">
        <div className="line-clamp-1 font-bold">{item.name}</div>
        {item.restaurant && (
          <div className="mt-0.5 flex items-center gap-1 text-xs font-medium text-ink-muted">
            <span className="truncate">{item.restaurant.displayName}</span>
            {item.restaurant.verificationStatus === "APPROVED" && <VerifiedBadge />}
          </div>
        )}
        {item.description && <p className="mt-0.5 line-clamp-2 text-xs text-ink-muted">{item.description}</p>}
        <div className="mt-1.5 flex items-center justify-between">
          <span className="tabular font-extrabold text-brand-600">{formatMoney(item.priceCents, item.currency)}</span>
          <RatingPill avg={item.ratingAvg} count={item.ratingCount} />
        </div>
      </div>
    </Link>
    {open && <ItemSheet itemId={item.id} open onClose={() => setOpen(false)} />}
    </>
  );
}

export function RestaurantCard({ r, delivery }: { delivery?: { km: number | null; deliverable: boolean; feeCents: number | null } | null; r: { slug: string; displayName: string; logoUrl: string | null; coverUrl: string | null; cuisine: string | null; area: string | null; city: string | null; verificationStatus: string; ratingAvg: number; ratingCount: number; deliveryEnabled: boolean; pickupEnabled: boolean; openingHours: unknown; orderingEnabled?: boolean; avgPrepMinutes?: number | null; _count?: { menuItems: number } } }) {
  const t = useT();
  const locale = useLocale();
  // Worked out after hydration: the server and the browser may disagree at opening/closing time.
  const now = useNow();
  const open = now == null ? null : isOpenAt(r.openingHours as OpeningHours, new Date(now));
  // Switched offline from the dashboard, or outside opening hours: clearly closed.
  const closed = r.orderingEnabled === false || open === false;
  const prep = r.avgPrepMinutes ?? null;
  return (
    <Link href={`/r/${r.slug}`} prefetch className="card block overflow-hidden active:scale-[0.99]">
      <div className="relative aspect-[16/9] bg-gradient-to-br from-brand-100 to-brand-200">
        {r.coverUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={r.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
        )}
        {closed ? (
          <span className="absolute end-3 top-3 rounded-full bg-red-600 px-3 py-1 text-xs font-extrabold text-white shadow-md" data-testid="closed-badge">{t("Closed now")}</span>
        ) : (
          open && <Badge tone="green" className="absolute end-3 top-3 bg-white/95 shadow-sm">{t("Open now")}</Badge>
        )}
        <div className="absolute bottom-3 start-3 h-16 w-16 overflow-hidden rounded-2xl border-[3px] border-white bg-white shadow-lg">
          {r.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.logoUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="grid h-full place-items-center bg-brand-500 text-2xl font-black text-white">{r.displayName[0]}</div>
          )}
        </div>
      </div>
      <div className="px-4 pb-4 pt-3">
        <div className="flex items-center gap-1.5 text-lg font-bold">
          <span className="truncate">{r.displayName}</span>
          {r.verificationStatus === "APPROVED" && <VerifiedBadge />}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
          {prep != null && prep > 0 && (
            <span className="inline-flex items-center gap-1">
              <Timer className="h-4 w-4" />
              {t("{a}–{b} mins", { a: prep, b: prep + 15 })}
            </span>
          )}
          <RatingPill avg={r.ratingAvg} count={r.ratingCount} />
          {r.cuisine && <span className="truncate">{r.cuisine}</span>}
          {(r.area || r.city) && (
            <span className="inline-flex items-center gap-0.5">
              <MapPin className="h-3.5 w-3.5" />
              {r.area || r.city}
            </span>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {delivery ? (
            delivery.deliverable ? (
              <Badge tone="green">{t("Delivers to you")}{delivery.km != null ? ` · ${formatKm(delivery.km, locale)}` : ""}</Badge>
            ) : (
              <Badge tone="gray">{delivery.km != null ? t("{km} away · no delivery to you", { km: formatKm(delivery.km, locale) }) : t("No delivery to you")}</Badge>
            )
          ) : (
            r.deliveryEnabled && <Badge tone="brand">{t("Delivery")}</Badge>
          )}
          {r.pickupEnabled && <Badge>{t("Pickup")}</Badge>}
        </div>
      </div>
    </Link>
  );
}

export function ReelThumb({ href, posterUrl, views, className, label, price, sub }: { href: string; posterUrl: string | null; views: number; className?: string; label?: string; price?: string; sub?: string }) {
  return (
    <Link href={href} className={cn("relative block aspect-[9/16] overflow-hidden bg-black", className)} data-testid="reel-thumb">
      {posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={posterUrl} alt={label ?? ""} className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <div className="grid h-full place-items-center text-white/50">
          <Play className="h-6 w-6" />
        </div>
      )}
      {price ? (
        // Dish, price and restaurant on the tile, so a budget search can be checked at a glance.
        <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-1.5 pb-1.5 pt-8 text-white text-shadow">
          <span className="block truncate text-[12px] font-bold leading-tight">{label}</span>
          <span className="flex items-center justify-between gap-1 text-[12px] leading-tight">
            <span className="font-extrabold text-brand-300" data-testid="reel-thumb-price" dir="ltr">{price}</span>
            <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-white/85">
              <Eye className="h-3 w-3" />
              {compactNumber(views)}
            </span>
          </span>
          {sub && <span className="block truncate text-[11px] text-white/80">{sub}</span>}
        </span>
      ) : (
        <span className="absolute bottom-1.5 start-1.5 inline-flex items-center gap-1 text-xs font-bold text-white text-shadow">
          <Eye className="h-3.5 w-3.5" />
          {compactNumber(views)}
        </span>
      )}
    </Link>
  );
}
