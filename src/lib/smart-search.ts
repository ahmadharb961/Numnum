/**
 * "Smart search": a spoken (or typed) sentence like "a chicken burger under $6 in Beirut" turned
 * into the Explore filters. Claude reads the sentence; everything it returns is checked here
 * against the real categories, areas and cuisines before it reaches the search.
 */

export type SmartFacets = { categories: { slug: string; name: string }[]; areas: string[]; cuisines: string[] };

export type SmartFilters = {
  type: "dishes" | "reels" | "restaurants" | "creators";
  q: string | null;
  category: string | null;
  cuisine: string | null;
  area: string | null;
  minPrice: number | null;
  maxPrice: number | null;
  delivery: boolean;
  pickup: boolean;
  minRating: number | null;
};

export const MAX_SMART_TEXT = 300;

export const SMART_SEARCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["type", "q", "category", "cuisine", "area", "minPrice", "maxPrice", "delivery", "pickup", "minRating"],
  properties: {
    type: { type: "string", enum: ["dishes", "reels", "restaurants", "creators"] },
    q: { type: ["string", "null"] },
    category: { type: ["string", "null"] },
    cuisine: { type: ["string", "null"] },
    area: { type: ["string", "null"] },
    minPrice: { type: ["number", "null"] },
    maxPrice: { type: ["number", "null"] },
    delivery: { type: "boolean" },
    pickup: { type: "boolean" },
    minRating: { type: ["number", "null"] },
  },
} as const;

export function smartSearchPrompt(f: SmartFacets, lbpPerUsd = 89_500) {
  return `You turn what a customer says into search filters for numnum, a food ordering app in Lebanon.
The customer may speak English, Arabic, Lebanese Arabic or a mix (e.g. "baddi burger djej ta7t 6 dollar bi Beirut").

Fields:
- type: "dishes" (default: food to order), "restaurants" (they ask for a place/restaurant), "creators" (food bloggers, influencers, creators), "reels" (videos).
- category: one slug from this list when the food clearly fits, else null: ${f.categories.map((c) => `${c.slug} (${c.name})`).join(", ")}.
- q: one or two short English search words that are NOT already covered by the category, e.g. "chicken" for a chicken burger with category burgers. For a restaurant or creator name, put the name. Otherwise null. Never put prices, places or filler words in q.
- area: the place they mention, copied from this list when it matches (spelling may differ): ${f.areas.join(", ") || "none"}; or a Lebanese city or area name such as Beirut, Jounieh, Tripoli. Null if none.
- cuisine: one from this list only when they name a cuisine: ${f.cuisines.join(", ") || "none"}. Else null.
- minPrice / maxPrice: in US dollars. "under/less than 6" means maxPrice 6. Convert Lebanese pounds at ${lbpPerUsd.toLocaleString("en-US")} LBP per dollar. Null if not said.
- delivery / pickup: true only if they ask for it.
- minRating: 4 or 4.5 only if they ask for good / top rated. Else null.
If the sentence is not about finding food, restaurants or creators, return type "dishes" and every other field null or false.`;
}

const clean = (s: unknown, max = 40) => (typeof s === "string" && s.trim() ? s.trim().slice(0, max) : null);
const price = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 && n < 10_000 ? Math.round(n * 100) / 100 : null);
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\u0600-\u06ff]/g, "");

/** Keep only values the search understands; unknown categories, cuisines and odd prices are dropped. */
export function sanitizeSmartFilters(raw: unknown, f: SmartFacets): SmartFilters {
  const r = (raw ?? {}) as Record<string, unknown>;
  const type = r.type === "reels" || r.type === "restaurants" || r.type === "creators" ? r.type : "dishes";
  const category = typeof r.category === "string" && f.categories.some((c) => c.slug === r.category) ? r.category : null;
  const cuisineRaw = clean(r.cuisine);
  const cuisine = cuisineRaw ? (f.cuisines.find((c) => norm(c) === norm(cuisineRaw)) ?? null) : null;
  const areaRaw = clean(r.area);
  // Prefer the spelling restaurants use; a city that isn't in the list still works (it matches city too).
  const area = areaRaw ? (f.areas.find((a) => norm(a) === norm(areaRaw)) ?? areaRaw) : null;
  let minPrice = price(r.minPrice);
  let maxPrice = price(r.maxPrice);
  if (minPrice != null && maxPrice != null && minPrice > maxPrice) [minPrice, maxPrice] = [maxPrice, minPrice];
  const rating = typeof r.minRating === "number" && r.minRating >= 1 && r.minRating <= 5 ? r.minRating : null;
  return {
    type,
    q: clean(r.q),
    category: type === "dishes" || type === "reels" ? category : null,
    cuisine,
    area,
    minPrice: type === "creators" ? null : minPrice,
    maxPrice: type === "creators" ? null : maxPrice,
    delivery: r.delivery === true,
    pickup: r.pickup === true,
    minRating: rating,
  };
}

/** The Explore URL params for these filters (null clears a param). */
export function smartFiltersToParams(s: SmartFilters): Record<string, string | null> {
  return {
    type: s.type === "dishes" ? null : s.type,
    q: s.q,
    category: s.category,
    cuisine: s.cuisine,
    area: s.area,
    minPrice: s.minPrice != null ? String(s.minPrice) : null,
    maxPrice: s.maxPrice != null ? String(s.maxPrice) : null,
    delivery: s.delivery ? "1" : null,
    pickup: s.pickup ? "1" : null,
    minRating: s.minRating != null ? String(s.minRating) : null,
  };
}
