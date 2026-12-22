/**
 * Voice ordering: "a zaatar man2ousheh from Manousheh Corner with khodra and a Diet Pepsi" → cart lines.
 * Claude picks dishes and options by short ids from the real menu; `buildVoiceLines` checks every
 * pick against the menu, fills required choices the customer didn't say, and prices the lines.
 * Nothing is ordered: the lines go to the cart for the customer to check.
 */
import { effectiveBounds, validateSelections, type CustomizationGroupDef, type Selections } from "./customization";

export const MAX_VOICE_LINES = 20;

export type VoiceLine = { menuItemId: string; name: string; unitBaseCents: number; unitOptionsCents: number; quantity: number; selections: Selections; summary: string[]; note: string | null };
/** `picked`: required choices the customer didn't say, chosen for them (shown so they can change them). */
export type VoiceOrderResult = { lines: VoiceLine[]; missing: string[]; picked: string[] };

export type VoiceMenuItem = { id: string; name: string; description: string | null; priceCents: number; dietary?: string[]; groups: CustomizationGroupDef[] };

/** What the customer can be delivered to: their saved addresses (Home, Work…) and the location set in the app. */
export type VoicePlace = { key: string; label: string; detail: string };
/** One restaurant open now, with every fact a request might depend on. */
export type VoiceRestaurant = {
  id: string;
  name: string;
  cuisine: string | null;
  area: string | null;
  currency: string;
  rating: number;
  reviews: number;
  prepMinutes: number;
  pickup: boolean;
  minOrderCents: number | null;
  deals: string[];
  /** Per place key: delivery fee and estimated minutes, or null when it doesn't deliver there. */
  delivery: Record<string, { feeCents: number; minutes: number; km: number } | null>;
  dishes: { name: string; priceCents: number; dietary: string[]; rating: number; reviews: number }[];
};

export const PICK_RESTAURANT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["restaurant", "fulfillment", "place", "reason", "unmet", "needLocation"],
  properties: {
    needLocation: { type: "boolean" },
    restaurant: { type: ["string", "null"] },
    fulfillment: { type: "string", enum: ["DELIVERY", "PICKUP", "EITHER"] },
    place: { type: ["string", "null"] },
    reason: { type: "string" },
    unmet: { type: "array", items: { type: "string" } },
  },
} as const;

const fmt = (c: number, currency: string) => (currency === "LBP" ? `${Math.round(c / 100).toLocaleString("en-US")} LBP` : `$${(c / 100).toFixed(2)}`);

/** Everything the model may need to honour any request: rating, speed, price, diet, deals, delivery to each address. */
export function pickRestaurantPrompt(list: VoiceRestaurant[], places: VoicePlace[], lbpPerUsd: number, now: string) {
  const placeLines = places.length ? places.map((p) => `- ${p.key}: ${p.label} (${p.detail})`).join("\n") : "- none (the customer has no saved address or location yet)";
  const rows = list.map((r) => {
    const deliv = places.map((p) => {
      const d = r.delivery[p.key];
      return d ? `${p.key}: fee ${fmt(d.feeCents, r.currency)}, ~${d.minutes} min, ${d.km.toFixed(1)} km` : `${p.key}: no delivery`;
    });
    const dishes = r.dishes.map((d) => `${d.name} ${fmt(d.priceCents, r.currency)}${d.dietary.length ? ` [${d.dietary.join(", ")}]` : ""}${d.reviews ? ` ${d.rating.toFixed(1)}★(${d.reviews})` : ""}`);
    return [
      `## ${r.id}: ${r.name}${r.cuisine ? ` (${r.cuisine})` : ""}${r.area ? `, ${r.area}` : ""}`,
      `rating ${r.reviews ? `${r.rating.toFixed(1)}★ from ${r.reviews} reviews` : "no reviews yet"}; prep ~${r.prepMinutes} min; pickup ${r.pickup ? "yes" : "no"}; min order ${r.minOrderCents ? fmt(r.minOrderCents, r.currency) : "none"}`,
      `delivery: ${deliv.join("; ") || "no address to check"}`,
      r.deals.length ? `deals now: ${r.deals.join("; ")}` : "deals now: none",
      `dishes: ${dishes.join(" | ")}`,
    ].join("\n");
  });
  return `You help a customer of numnum, a food ordering app in Lebanon, order by voice. They speak English, Arabic, Lebanese Arabic or a mix (Arabizi like "man2ousheh" is common). It is ${now} in Beirut.
They can ask for anything: a named restaurant, a dish, a kind of food, top rated, cheapest, fastest, under a time, under a budget, a diet (gluten free, vegan, vegetarian…), a deal, delivery to a saved address ("home", "work", "my place"), pickup, a number of people. Honour EVERY condition they give, using only the facts below. Never invent facts.

Places the customer can be delivered to:
${placeLines}

Restaurants open right now (prices in their own currency; ${lbpPerUsd.toLocaleString("en-US")} LBP = $1; "~N min" for delivery is an estimate: preparation + travel):
${rows.join("\n\n")}

"Near me", "closest", "around me", "my location", "where I am now", "حدي", "قريب مني", "موقعي" mean the place "here" (their location right now): prefer the restaurant with the smallest km to it.

Return:
- needLocation: true only if they ask to use their current location or something near them, and there is no place "here" above (or they explicitly ask to take their location now and the place "here" is not marked "from GPS now"). Then the app gets their location and asks again; the other fields don't matter.
- restaurant: the id of the one restaurant that best meets all their conditions; if they name a restaurant, that one. When "top rated" matters, prefer a high rating backed by more reviews over a perfect score from 1-2 reviews. Null only if no restaurant has anything like what they want.
- fulfillment: "DELIVERY" or "PICKUP" if they said so or it follows from what they said (an address or "deliver" means DELIVERY); else "EITHER".
- place: the place key for delivery that they mean ("home" → the place labelled Home; if they just say "deliver" use the default place); null for pickup or if unclear.
- reason: one short sentence in the customer's own language saying why this restaurant fits, using restaurant facts only (rating, ~minutes, delivery fee, deal, price range). Don't name specific dishes or dish prices: the dishes are chosen in a later step.
- unmet: each restaurant-level condition that cannot be met (time, rating, delivery to that place, budget, a diet no restaurant offers, a deal), in their language, with the closest you found (e.g. "Nothing arrives in under 30 min; the fastest is ~38 min"). Don't list dish details such as options, removals, sizes or spice: those are matched in the next step. Empty if all are met.`;
}

export const ORDER_LINES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["lines", "missing"],
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["dish", "quantity", "options", "note"],
        properties: { dish: { type: "string" }, quantity: { type: "integer" }, options: { type: "array", items: { type: "string" } }, note: { type: ["string", "null"] } },
      },
    },
    missing: { type: "array", items: { type: "string" } },
  },
} as const;


/** The menu with short ids (d1, d1o2…) so the model copies short, checkable references. */
export function orderLinesPrompt(restaurant: string, menu: VoiceMenuItem[], currency = "USD") {
  const rows = menu.map((m, i) => {
    const groups = m.groups
      .filter((g) => g.type !== "TEXT")
      .map((g, gi) => {
        const { min, max } = effectiveBounds(g);
        const opts = g.options.filter((o) => o.available).map((o, oi) => `d${i + 1}g${gi + 1}o${oi + 1}=${o.name}${o.priceDeltaCents ? ` (+${fmt(o.priceDeltaCents, currency)})` : ""}`);
        return `    ${g.name} [${g.type === "SINGLE" ? "pick 1" : `pick ${min}-${max}`}${min > 0 ? ", required" : ""}]: ${opts.join("; ")}`;
      });
    const diet = m.dietary?.length ? ` [${m.dietary.join(", ")}]` : "";
    return [`d${i + 1}: ${m.name} ${fmt(m.priceCents, currency)}${diet}${m.description ? ` - ${m.description.slice(0, 120)}` : ""}`, ...groups].join("\n");
  });
  return `A customer orders from ${restaurant} by voice (English, Arabic, Lebanese Arabic or a mix; Arabizi like "man2ousheh", "djej", "khodra" (vegetables) is common).
Turn what they say into order lines using ONLY this menu:
${rows.join("\n")}

For each thing they want: dish = its id (d1, d2…), quantity (default 1), options = ids of the options they asked for (e.g. "with khodra" → the vegetables option of that dish, if it has one). Only pick options they said; leave out required ones they didn't mention.
note = in English, every extra or change they asked for on that dish that no option covers, e.g. "with vegetables (khodra)", "well done", "extra toum". Never drop a request: if there is no option for it, it goes in the note. Else null.
If they name a kind of food rather than a dish (e.g. "pizza", "a burger"), pick the one dish on the menu that fits best.
Conditions about time, rating, delivery, address, pickup or deals are not dishes: never put them in missing. missing is only for dishes or drinks they asked for that this menu doesn't have.
Honour every condition they give: a diet (only dishes labelled or clearly described that way, e.g. gluten free), a budget (keep the whole order within it), a number of people (enough food for them), cheapest or best rated.
A drink or side they name is its own line if it is a dish on the menu.
missing = drinks or dishes they asked for that this menu doesn't have at all, in their words (e.g. "Diet Pepsi"). Never put something in missing that you added as a line. Never invent dishes.`;
}

type Raw = { lines?: { dish?: unknown; quantity?: unknown; options?: unknown; note?: unknown }[]; missing?: unknown };

export function buildVoiceLines(raw: unknown, menu: VoiceMenuItem[]): VoiceOrderResult {
  const r = (raw ?? {}) as Raw;
  const lines: VoiceLine[] = [];
  const picked: string[] = [];
  const missing = Array.isArray(r.missing) ? r.missing.filter((m): m is string => typeof m === "string" && !!m.trim()).map((m) => m.trim().slice(0, 60)).slice(0, 10) : [];
  for (const l of (Array.isArray(r.lines) ? r.lines : []).slice(0, MAX_VOICE_LINES)) {
    const di = typeof l.dish === "string" ? Number(/^d(\d+)$/.exec(l.dish.trim())?.[1]) : NaN;
    const m = Number.isInteger(di) ? menu[di - 1] : undefined;
    if (!m) continue;
    const quantity = typeof l.quantity === "number" && Number.isFinite(l.quantity) ? Math.min(50, Math.max(1, Math.round(l.quantity))) : 1;
    const asked = new Set(Array.isArray(l.options) ? l.options.filter((o): o is string => typeof o === "string") : []);
    const selections: Selections = {};
    m.groups.forEach((g, gi) => {
      if (g.type === "TEXT") return;
      const avail = g.options.filter((o) => o.available);
      const { min, max } = effectiveBounds(g);
      let ids = g.options.map((o, oi) => (asked.has(`d${di}g${gi + 1}o${oi + 1}`) && o.available ? o.id : null)).filter((x): x is string => !!x).slice(0, max);
      if (ids.length < min) {
        // A required choice they didn't say (e.g. size): take the first options and tell them.
        const extra = avail.filter((o) => !ids.includes(o.id)).slice(0, min - ids.length);
        ids = [...ids, ...extra.map((o) => o.id)];
        if (extra.length) picked.push(`${m.name}: ${g.name} ${extra.map((o) => o.name).join(", ")}`);
      }
      if (ids.length) selections[g.id] = ids;
    });
    const v = validateSelections(m.groups, selections);
    if (!v.ok) {
      missing.push(m.name);
      continue;
    }
    const note = typeof l.note === "string" && l.note.trim() ? l.note.trim().slice(0, 200) : null;
    lines.push({ menuItemId: m.id, name: m.name, unitBaseCents: m.priceCents, unitOptionsCents: v.unitOptionsCents, quantity, selections, summary: v.chosen.map((c) => c.optionName), note });
  }
  return { lines, missing: [...new Set(missing)], picked: [...new Set(picked)] };
}
