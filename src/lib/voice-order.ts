/**
 * Voice ordering: "a zaatar man2ousheh from Manousheh Corner with khodra and a Diet Pepsi" → cart lines.
 * Claude picks dishes and options by short ids from the real menu; `buildVoiceLines` checks every
 * pick against the menu, fills required choices the customer didn't say, and prices the lines.
 * Nothing is ordered: the lines go to the cart for the customer to check.
 */
import { effectiveBounds, validateSelections, type CustomizationGroupDef, type Selections } from "./customization";

export const MAX_VOICE_LINES = 20;

export type VoiceMenuItem = { id: string; name: string; description: string | null; priceCents: number; groups: CustomizationGroupDef[] };
export type VoiceRestaurant = { id: string; name: string; cuisine: string | null; area: string | null };

export type VoiceLine = { menuItemId: string; name: string; unitBaseCents: number; unitOptionsCents: number; quantity: number; selections: Selections; summary: string[]; note: string | null };
/** `picked`: required choices the customer didn't say, chosen for them (shown so they can change them). */
export type VoiceOrderResult = { lines: VoiceLine[]; missing: string[]; picked: string[] };

export const PICK_RESTAURANT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["restaurant"],
  properties: { restaurant: { type: ["string", "null"] } },
} as const;

export function pickRestaurantPrompt(list: VoiceRestaurant[]) {
  return `A customer of numnum, a food ordering app in Lebanon, says what they want to order (English, Arabic, Lebanese Arabic or a mix; Arabizi like "man2ousheh" is common).
Return the id of the restaurant they name, from this list (names may be misspelled or said in Arabic). If they name no restaurant, return the restaurant whose name or cuisine clearly fits the food, only when exactly one fits; otherwise null.
${list.map((r) => `${r.id}: ${r.name}${r.cuisine ? ` (${r.cuisine})` : ""}${r.area ? `, ${r.area}` : ""}`).join("\n")}`;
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

const money = (c: number) => `$${(c / 100).toFixed(2)}`;

/** The menu with short ids (d1, d1o2…) so the model copies short, checkable references. */
export function orderLinesPrompt(restaurant: string, menu: VoiceMenuItem[]) {
  const rows = menu.map((m, i) => {
    const groups = m.groups
      .filter((g) => g.type !== "TEXT")
      .map((g, gi) => {
        const { min, max } = effectiveBounds(g);
        const opts = g.options.filter((o) => o.available).map((o, oi) => `d${i + 1}g${gi + 1}o${oi + 1}=${o.name}${o.priceDeltaCents ? ` (+${money(o.priceDeltaCents)})` : ""}`);
        return `    ${g.name} [${g.type === "SINGLE" ? "pick 1" : `pick ${min}-${max}`}${min > 0 ? ", required" : ""}]: ${opts.join("; ")}`;
      });
    return [`d${i + 1}: ${m.name} ${money(m.priceCents)}${m.description ? ` - ${m.description.slice(0, 120)}` : ""}`, ...groups].join("\n");
  });
  return `A customer orders from ${restaurant} by voice (English, Arabic, Lebanese Arabic or a mix; Arabizi like "man2ousheh", "djej", "khodra" (vegetables) is common).
Turn what they say into order lines using ONLY this menu:
${rows.join("\n")}

For each thing they want: dish = its id (d1, d2…), quantity (default 1), options = ids of the options they asked for (e.g. "with khodra" → the vegetables option of that dish, if it has one). Only pick options they said; leave out required ones they didn't mention.
note = in English, every extra or change they asked for on that dish that no option covers, e.g. "with vegetables (khodra)", "well done", "extra toum". Never drop a request: if there is no option for it, it goes in the note. Else null.
If they name a kind of food rather than a dish (e.g. "pizza", "a burger"), pick the one dish on the menu that fits best.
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
