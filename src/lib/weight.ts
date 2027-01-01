// Dishes sold by weight (knefeh, sweets, nuts, meat, mezze trays): the restaurant sets a price per kg
// and the weights it sells; the customer picks one and pays that share of the kg price. The weight is a
// required single-choice "Weight" group, so the dish page, cart, order, receipt and Ask numnum all treat
// it like any other choice (the order shows "Weight: 1 kg").
import type { CustomizationGroupDef } from "./customization";

/** The weights a restaurant can offer, in grams. */
export const WEIGHT_CHOICES = [100, 250, 500, 750, 1000, 1500, 2000, 3000, 5000] as const;
export const DEFAULT_WEIGHTS = [250, 500, 1000];
/** The group's id in a cart's choices. */
export const WEIGHT_GROUP_ID = "weight";

/** "250 g", "½ kg", "1 kg", "1½ kg", "2 kg" (pass translated units for Arabic: "كغ", "غ"). */
export function weightLabel(grams: number, u: { kg: string; g: string } = { kg: "kg", g: "g" }): string {
  if (grams < 1000 && grams !== 500) return `${grams} ${u.g}`;
  const kg = grams / 1000;
  const whole = Math.floor(kg);
  const frac = kg - whole;
  const half = Math.abs(frac - 0.5) < 1e-9;
  if (frac === 0) return `${whole} ${u.kg}`;
  if (half) return `${whole || ""}½ ${u.kg}`;
  return `${kg} ${u.kg}`;
}

/** The price of a weight from the price per kg (rounded to the currency's smallest unit). */
export function weightPrice(pricePerKgCents: number, grams: number): number {
  return Math.round((pricePerKgCents * grams) / 1000);
}

/** Only weights from the list, sorted, no repeats. */
export function cleanWeights(raw: unknown): number[] {
  const list = (Array.isArray(raw) ? raw : []).map(Number).filter((g) => (WEIGHT_CHOICES as readonly number[]).includes(g));
  return Array.from(new Set(list)).sort((a, b) => a - b);
}

type WeightDish = { soldByWeight: boolean; weightGrams: number[]; priceCents: number };

/** The dish's price before choices: 0 for a dish sold by weight (the weight choice carries the price). */
export function basePrice(d: WeightDish): number {
  return d.soldByWeight && cleanWeights(d.weightGrams).length ? 0 : d.priceCents;
}

/** The required "Weight" choice for a dish sold by weight (null otherwise). The smallest weight is preselected. */
export type WeightGroup = Omit<CustomizationGroupDef, "options" | "type"> & {
  type: "SINGLE";
  options: { id: string; name: string; priceDeltaCents: number; available: boolean; isDefault: boolean }[];
};
export function weightGroup(d: WeightDish): WeightGroup | null {
  const weights = cleanWeights(d.weightGrams);
  if (!d.soldByWeight || !weights.length) return null;
  return {
    id: WEIGHT_GROUP_ID,
    name: "Weight",
    type: "SINGLE",
    required: true,
    minSelect: 1,
    maxSelect: 1,
    options: weights.map((g, i) => ({ id: String(g), name: weightLabel(g), priceDeltaCents: weightPrice(d.priceCents, g), available: true, isDefault: i === 0 })),
  };
}
