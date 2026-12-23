import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { adWindow, beirutDayStart, quoteAd, readAdPrices, DEFAULT_AD_PRICES } from "@/lib/ads";
import { placeFeedAds } from "@/server/ads";

describe("ad pricing", () => {
  it("is the price per day times the days, with no discount", () => {
    expect(quoteAd(DEFAULT_AD_PRICES, "APP_OPEN", 1).totalCents).toBe(15000);
    expect(quoteAd(DEFAULT_AD_PRICES, "FEED", 7).totalCents).toBe(10500);
    expect(quoteAd(DEFAULT_AD_PRICES, "RESTAURANTS_TOP", 30).totalCents).toBe(90000);
    expect(quoteAd(DEFAULT_AD_PRICES, "FEED", 99).days).toBe(30);
  });
  it("keeps saved prices and falls back on bad ones", () => {
    const p = readAdPrices({ perDayCents: { APP_OPEN: 12000, FEED: -5, RESTAURANTS_TOP: "x" } });
    expect(p.perDayCents).toEqual({ APP_OPEN: 12000, FEED: 1500, RESTAURANTS_TOP: 3000 });
  });
});

describe("ad days (Beirut time)", () => {
  it("runs from midnight of the first day to the end of the last day", () => {
    // Winter: Beirut is UTC+2.
    expect(beirutDayStart("2027-01-10").toISOString()).toBe("2027-01-09T22:00:00.000Z");
    // Summer: UTC+3.
    expect(beirutDayStart("2027-07-10").toISOString()).toBe("2027-07-09T21:00:00.000Z");
    const w = adWindow("2027-01-10", 3);
    expect(w.startDate.toISOString()).toBe("2027-01-09T22:00:00.000Z");
    expect(w.endDate.toISOString()).toBe("2027-01-12T21:59:59.999Z");
  });
});

describe("sponsored reels in the feed", () => {
  const reels = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}` }));
  it("puts them 5th, then every 7th, and never twice", () => {
    const ads = new Map([
      ["r15", "ad1"],
      ["r2", "ad2"],
    ]);
    const out = placeFeedAds(reels, ads).map((r) => r.id);
    expect(out).toHaveLength(20);
    expect(new Set(out).size).toBe(20);
    expect(ads.has(out[4])).toBe(true);
    expect(ads.has(out[11])).toBe(true);
    expect(out.slice(0, 4).some((id) => ads.has(id))).toBe(false);
  });
  it("leaves the feed alone without ads", () => {
    expect(placeFeedAds(reels, new Map())).toBe(reels);
  });
});
