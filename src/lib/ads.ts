// Ads: placements, per-day pricing and Beirut-day dates (pure: used by the server, the pages and tests).

export const AD_PLACEMENTS = ["APP_OPEN", "FEED", "RESTAURANTS_TOP"] as const;
export type AdPlacementName = (typeof AD_PLACEMENTS)[number];

export const PLACEMENT_INFO: Record<AdPlacementName, { name: string; short: string; needsReel: boolean; about: string }> = {
  APP_OPEN: { name: "Opening ad", short: "Opening", needsReel: true, about: "Full screen when customers open numnum: your reel plays for up to 10 seconds with an Order now button. One restaurant per day." },
  FEED: { name: "Sponsored reel", short: "Feed", needsReel: true, about: "Your reel shows in the For You feed every few reels, marked Ad, with the Order button on your dish." },
  RESTAURANTS_TOP: { name: "Featured restaurant", short: "Featured", needsReel: false, about: "Your restaurant first on the Restaurants tab, in a big Featured card." },
};

export type AdPrices = { perDayCents: Record<AdPlacementName, number> };
export const DEFAULT_AD_PRICES: AdPrices = { perDayCents: { APP_OPEN: 15000, FEED: 1500, RESTAURANTS_TOP: 3000 } };
export const MAX_AD_DAYS = 30;

/** Per-day price × days. No discounts. */
export function quoteAd(prices: AdPrices, placement: AdPlacementName, days: number) {
  const perDayCents = prices.perDayCents[placement];
  const d = Math.max(1, Math.min(MAX_AD_DAYS, Math.floor(days)));
  return { days: d, perDayCents, totalCents: perDayCents * d };
}

export function readAdPrices(v: unknown): AdPrices {
  const o = (v && typeof v === "object" ? v : {}) as Partial<AdPrices>;
  const per = (o.perDayCents ?? {}) as Partial<Record<AdPlacementName, number>>;
  const cents = (x: unknown, d: number) => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 10_000_000 ? x : d);
  return { perDayCents: { APP_OPEN: cents(per.APP_OPEN, DEFAULT_AD_PRICES.perDayCents.APP_OPEN), FEED: cents(per.FEED, DEFAULT_AD_PRICES.perDayCents.FEED), RESTAURANTS_TOP: cents(per.RESTAURANTS_TOP, DEFAULT_AD_PRICES.perDayCents.RESTAURANTS_TOP) } };
}

// ───── Days in Beirut ─────

const ymdFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
function parts(t: Date) {
  const p = Object.fromEntries(ymdFmt.formatToParts(t).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** Today's date in Beirut, "YYYY-MM-DD". */
export function beirutToday(now = new Date()) {
  return parts(now).ymd;
}

/** The instant a Beirut day starts (handles summer/winter time). */
export function beirutDayStart(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  let t = Date.UTC(y, m - 1, d) - 4 * 3600_000;
  for (let i = 0; i < 8; i++) {
    const p = parts(new Date(t));
    if (p.ymd === ymd && p.hour === 0) return new Date(t);
    t += 3600_000;
  }
  return new Date(Date.UTC(y, m - 1, d) - 2 * 3600_000);
}

export function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** A booking of `days` days from `startYmd`: from the start of the first day to the end of the last. */
export function adWindow(startYmd: string, days: number) {
  return { startDate: beirutDayStart(startYmd), endDate: new Date(beirutDayStart(addDays(startYmd, days)).getTime() - 1) };
}

export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
