import type { Metadata } from "next";
import Link from "@/components/link";
import { getBlocks } from "@/server/blocks";
import { browseRestaurants, facets } from "@/server/search";
import { offersCount } from "@/server/offers";
import { Flame } from "lucide-react";
import { AiOrderButton } from "@/components/customer/ai-order";
import { smartSearchConfigured, transcribeConfigured } from "@/server/smart-search";
import { customerLocation } from "@/server/location";
import { quoteDelivery } from "@/lib/geo";
import { LocationChip } from "@/components/customer/location-picker";
import { RestaurantsBrowser, type BrowseRestaurant } from "@/components/customer/restaurants-browser";
import { getLocale, getT } from "@/i18n/server";
import { localName } from "@/i18n/core";
import { featuredRestaurantAd } from "@/server/ads";
import { FeaturedAdCard } from "@/components/customer/featured-ad";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Restaurants"), description: t("Restaurants in Lebanon delivering through numnum — cash on delivery.") };
}
export const dynamic = "force-dynamic";

export default async function RestaurantsPage({ searchParams }: { searchParams: Promise<{ area?: string; near?: string; category?: string }> }) {
  const [t, locale, sp, loc, blocks, f] = await Promise.all([getT(), getLocale(), searchParams, customerLocation(), getBlocks(), facets()]);
  const [raw, offers, featured] = await Promise.all([browseRestaurants(blocks.restaurantIds), offersCount(blocks.restaurantIds), featuredRestaurantAd(loc, new Set(blocks.restaurantIds)).catch(() => null)]);
  // With a location: the distance on each card, and restaurants that deliver here first.
  const withQ = raw.map(({ latitude, longitude, deliveryZones, ...r }) => {
    const q = loc ? quoteDelivery({ latitude, longitude, deliveryZones }, loc) : null;
    return { r, q, delivery: q ? { km: q.km, deliverable: r.deliveryEnabled && q.deliverable, feeCents: q.deliverable ? q.feeCents : null } : null };
  });
  if (loc) withQ.sort((a, b) => Number(!!b.q?.deliverable) - Number(!!a.q?.deliverable) || (a.q?.km ?? 999) - (b.q?.km ?? 999));
  const restaurants: BrowseRestaurant[] = withQ.map(({ r, delivery }) => ({ r, delivery }));
  const categories = f.categories.map((c) => ({ slug: c.slug, label: localName(locale, c.name, c.nameAr), emoji: c.emoji, imageUrl: c.imageUrl }));

  return (
    <RestaurantsBrowser
      restaurants={restaurants}
      areas={f.areas}
      categories={categories}
      hasLocation={!!loc}
      initial={{ area: sp.area, near: sp.near === "1", category: categories.some((c) => c.slug === sp.category) ? sp.category : undefined }}
      header={
        <div className="flex items-center justify-between gap-2">
          <h1 className="shrink-0 text-2xl font-black tracking-tight">{t("Restaurants")}</h1>
          {/* min-w-0: on small phones the chip shrinks (its label truncates) instead of widening the page */}
          <LocationChip label={loc?.label ?? null} className="min-w-0" />
        </div>
      }
      banner={
        <div className="grid gap-3">
        {featured && <FeaturedAdCard ad={featured} />}
        {/* Two equal tiles: order by voice (AI fills the cart) and NumOffers (restaurants with deals now). */}
        <div className={smartSearchConfigured() && offers > 0 ? "grid grid-cols-2 gap-3" : "grid gap-3"}>
          {smartSearchConfigured() && <AiOrderButton transcribe={transcribeConfigured()} tile />}
          {offers > 0 && (
            <Link href="/offers" prefetch className="flex flex-col justify-between gap-3 rounded-2xl bg-gradient-to-r from-brand-600 to-brand-500 p-4 text-white shadow-lg shadow-brand-500/20 active:scale-[0.98]" data-testid="numoffers-banner">
              <span className="flex items-start justify-between">
                <span className="grid h-10 w-10 place-items-center rounded-full bg-white/20">
                  <Flame className="h-5 w-5" />
                </span>
                <span className="text-xl font-black leading-none rtl:-scale-x-100">›</span>
              </span>
              <span className="min-w-0">
                <span className="block text-lg font-black leading-tight">NumOffers</span>
                <span className="mt-0.5 block text-sm leading-snug text-white/90">{t(offers === 1 ? "1 restaurant with offers" : "{n} restaurants with offers", { n: offers })}</span>
              </span>
            </Link>
          )}
        </div>
        </div>
      }
      footer={
        <Link href="/business" className="text-sm font-semibold text-brand-600">
          {t("Own a restaurant? Join numnum →")}
        </Link>
      }
    />
  );
}
