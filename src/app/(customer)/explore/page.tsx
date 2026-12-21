import type { Metadata } from "next";
import { getBlocks } from "@/server/blocks";
import { SearchControls } from "@/components/customer/search-controls";
import { ExploreResults } from "@/components/customer/explore-results";
import { facets, parseSearchParams, restaurantsDeliveringTo } from "@/server/search";
import { exploreSearch } from "@/server/explore-search";
import { customerLocation } from "@/server/location";
import { getT } from "@/i18n/server";
import { smartSearchConfigured, transcribeConfigured } from "@/server/smart-search";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Explore food"), description: t("Search dishes, reels and restaurants across Lebanon.") };
}
export const dynamic = "force-dynamic";

export default async function ExplorePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const p = parseSearchParams(sp);
  const loc = await customerLocation();
  if (p.delivery && loc) p.nearIds = await restaurantsDeliveringTo(loc);
  // First page comes with the HTML; after that the browser asks /api/search as the person types.
  const [f, initial] = await Promise.all([facets(), exploreSearch({ ...p, page: 1, blockedIds: (await getBlocks()).restaurantIds }, loc ? { lat: loc.lat, lng: loc.lng } : null)]);
  return (
    <main className="pb-nav">
      {/* No Suspense around these: the page is always rendered per request, and streaming them
          as separate boundaries let them hydrate out of step with the search state (rare #418). */}
      <SearchControls facets={f} locationLabel={loc?.label ?? null} voice={smartSearchConfigured() ? { transcribe: transcribeConfigured() } : null} />
      <div className="container-wide pt-2">
        <ExploreResults initial={initial} categories={f.categories} />
      </div>
    </main>
  );
}
