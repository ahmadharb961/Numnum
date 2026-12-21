import { describe, expect, it } from "vitest";
import { sanitizeSmartFilters, smartFiltersToParams, smartSearchPrompt } from "@/lib/smart-search";

const facets = {
  categories: [
    { slug: "burgers", name: "Burgers" },
    { slug: "pizza", name: "Pizza" },
  ],
  areas: ["Hamra", "Achrafieh"],
  cuisines: ["Lebanese", "American"],
};

describe("smart search filters", () => {
  it("keeps a sensible reading of 'a chicken burger under $6 in Beirut'", () => {
    const f = sanitizeSmartFilters({ type: "dishes", q: "chicken", category: "burgers", cuisine: null, area: "Beirut", minPrice: null, maxPrice: 6, delivery: false, pickup: false, minRating: null }, facets);
    expect(f).toMatchObject({ type: "dishes", q: "chicken", category: "burgers", area: "Beirut", maxPrice: 6 });
    expect(smartFiltersToParams(f)).toMatchObject({ type: null, q: "chicken", category: "burgers", area: "Beirut", maxPrice: "6", minPrice: null });
  });

  it("drops what the search doesn't know and fixes odd values", () => {
    const f = sanitizeSmartFilters({ type: "nonsense", category: "sushi", cuisine: "american", area: "hamra", minPrice: 20, maxPrice: 5, minRating: 9 }, facets);
    expect(f.type).toBe("dishes");
    expect(f.category).toBeNull();
    expect(f.cuisine).toBe("American");
    expect(f.area).toBe("Hamra");
    expect([f.minPrice, f.maxPrice]).toEqual([5, 20]);
    expect(f.minRating).toBeNull();
  });

  it("never puts dish prices or categories on creators", () => {
    const f = sanitizeSmartFilters({ type: "creators", q: "foodie", category: "burgers", maxPrice: 6 }, facets);
    expect(f).toMatchObject({ type: "creators", q: "foodie", category: null, maxPrice: null });
    expect(smartFiltersToParams(f).type).toBe("creators");
  });

  it("tells the model the real categories, areas and exchange rate", () => {
    const p = smartSearchPrompt(facets, 89_500);
    expect(p).toContain("burgers (Burgers)");
    expect(p).toContain("Hamra");
    expect(p).toContain("89,500");
  });
});
