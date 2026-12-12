// Importing a menu from photos of the printed menu: the answer Claude must give (a JSON schema, so
// the reply always has this shape), and turning that answer into dishes. Pure functions only: see
// server/menu-photo.ts for the call itself.
import { z } from "zod";
import type { OmegaDish, OmegaMenu } from "./omega-menu";

export const MAX_MENU_PHOTOS = 8;
/** AI reads per restaurant per day: each one costs money, and a real menu needs one or two. */
export const MAX_PHOTO_READS_PER_DAY = 10;

/** The reply format given to Claude (structured outputs: the API guarantees the reply matches it). */
export const MENU_PHOTO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["restaurant_name", "currency", "currency_label", "sections"],
  properties: {
    restaurant_name: { type: ["string", "null"] },
    currency: { type: "string", enum: ["USD", "LBP", "other", "unknown"] },
    currency_label: { type: "string" },
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "dishes"],
        properties: {
          name: { type: "string" },
          dishes: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "name_ar", "description", "price"],
              properties: {
                name: { type: "string" },
                name_ar: { type: ["string", "null"] },
                description: { type: ["string", "null"] },
                price: { type: "number" },
              },
            },
          },
        },
      },
    },
  },
} as const;

/** Checked again on our side: a reply is never trusted just because it parsed. */
export const menuPhotoReply = z.object({
  restaurant_name: z.string().nullable(),
  currency: z.enum(["USD", "LBP", "other", "unknown"]),
  currency_label: z.string(),
  sections: z.array(
    z.object({
      name: z.string(),
      dishes: z.array(z.object({ name: z.string(), name_ar: z.string().nullable(), description: z.string().nullable(), price: z.number() })),
    }),
  ),
});
export type MenuPhotoReply = z.infer<typeof menuPhotoReply>;

export const MENU_PHOTO_PROMPT = `You read photos of a restaurant's printed menu (Lebanon; Arabic and/or English) and list every dish and drink that has a price.

Rules:
- Keep the menu's own sections, in order, with the section name as printed (English if printed in both languages).
- name: the dish name as printed, in English when the menu has English, otherwise in Arabic. Fix obvious letter-case only; never translate or invent.
- name_ar: the Arabic name when the menu prints one, otherwise null.
- description: the description or ingredients as printed, otherwise null. When a dish has several sizes or prices (for example "S 5 / L 8"), use the highest price and write the sizes and prices at the end of the description, like "Sizes: S 5, L 8".
- price: a plain number as printed, without currency or thousands separators ("450,000" is 450000, "6.5" is 6.5). Leave out anything without a readable price.
- currency: "USD" when prices are in dollars ($, USD), "LBP" when in Lebanese pounds (L.L., LBP, ل.ل), "other" for any other currency, "unknown" when the menu doesn't say. currency_label: the currency as printed, or "" when not printed.
- restaurant_name: the restaurant's name when printed, otherwise null.
- The same menu may continue across several photos; a dish shown twice is listed once. Skip anything you can't read clearly rather than guessing.`;

const clean = (s: string | null | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** A stable SKU from the dish name, so photographing the menu again updates the same dishes. */
export function photoSku(name: string, taken: Set<string>): string {
  const base =
    "menu-" +
    (name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 52) || "dish");
  let sku = base;
  for (let i = 2; taken.has(sku); i++) sku = `${base}-${i}`;
  taken.add(sku);
  return sku;
}

/** Claude's reply → the same menu shape as an Omega import (so both share the preview and the import). */
export function menuFromPhotoReply(reply: MenuPhotoReply, restaurantCurrency: string): OmegaMenu & { currencyGuessed: boolean } {
  const taken = new Set<string>();
  const sections: OmegaMenu["sections"] = [];
  for (const s of reply.sections) {
    const section = clean(s.name, 60) || "Menu";
    const dishes: OmegaDish[] = [];
    for (const d of s.dishes) {
      const name = clean(d.name, 120) || clean(d.name_ar, 120);
      if (!name || !(d.price > 0) || !Number.isFinite(d.price)) continue;
      const sku = photoSku(name, taken);
      dishes.push({ id: sku, sku, section, name, nameAr: clean(d.name_ar, 120) || null, description: clean(d.description, 1000) || null, price: d.price, photoUrl: null });
    }
    if (dishes.length) {
      const same = sections.find((x) => x.name === section);
      if (same) same.dishes.push(...dishes);
      else sections.push({ name: section, dishes });
    }
  }
  // When the menu doesn't print a currency, the restaurant's own is assumed (and the preview says so).
  const guessed = reply.currency === "unknown";
  const currency = reply.currency === "USD" || reply.currency === "LBP" ? reply.currency : guessed && (restaurantCurrency === "USD" || restaurantCurrency === "LBP") ? restaurantCurrency : null;
  return {
    slug: "",
    restaurantName: clean(reply.restaurant_name, 120),
    currency,
    currencyLabel: clean(reply.currency_label, 20) || (currency ?? "?"),
    currencyGuessed: guessed,
    sections,
  };
}

/** What the restaurant sends back after checking the preview (it may have fixed names and prices). */
export const photoImportDishes = z
  .array(
    z.object({
      sku: z.string().max(64).regex(/^menu-[\p{L}\p{N}-]+$/u),
      section: z.string().trim().min(1).max(60),
      name: z.string().trim().min(1).max(120),
      description: z.string().trim().max(1000).nullable(),
      price: z.number().positive().finite(),
    }),
  )
  .min(1, "Choose at least one dish to import")
  .max(2000);
