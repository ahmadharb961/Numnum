// Omega Software QR menus (menu.omegasoftware.ca/<restaurant>): read the menu the page itself loads,
// so names, prices and photos come through exactly. Pure functions only (no network): see
// server/omega-menu.ts for the fetching.

export const OMEGA_HOST = "menu.omegasoftware.ca";

export type OmegaDish = {
  /** Omega's id for the dish: the numnum SKU is `omega-<id>`, so importing again updates it. */
  id: string;
  sku: string;
  section: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  /** Only websites give this separately (an "Ingredients:" line); Omega and photos don't. */
  ingredients?: string | null;
  price: number;
  photoUrl: string | null;
};

export type OmegaMenu = {
  slug: string;
  restaurantName: string;
  /** The menu's currency as numnum knows it, or null when numnum doesn't support it (then `currencyLabel` says what it is). */
  currency: "USD" | "LBP" | null;
  currencyLabel: string;
  sections: { name: string; dishes: OmegaDish[] }[];
};

/** The restaurant's slug from an Omega menu link, or null when the link isn't an Omega menu. */
export function omegaSlug(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim().replace(/^(?!https?:\/\/)/i, "https://"));
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== OMEGA_HOST || !/^https?:$/.test(url.protocol)) return null;
  const slug = url.pathname.split("/").filter(Boolean)[0] ?? "";
  return /^[A-Za-z0-9_-]{1,80}$/.test(slug) ? slug : null;
}

/** "USD", "$", "LBP", "L.L.", "ل.ل" … → the numnum currency; anything else (AED, EUR…) → null. */
export function omegaCurrency(label: string): "USD" | "LBP" | null {
  const s = label.trim().toLowerCase();
  if (/^(usd|us\$|\$|dollars?|دولار)$/.test(s)) return "USD";
  if (/^(lbp|l\.?\s?l\.?|ل\.?\s?ل\.?|lira|ليرة|lebanese pound)$/.test(s)) return "LBP";
  return null;
}

/** Omega photos live on Omega's storage (Amazon S3, under act.omegapos.com); nothing else is downloaded. */
export function omegaPhotoUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.endsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const s3 = /^s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(url.hostname) && url.pathname.startsWith("/act.omegapos.com/");
  const own = url.hostname === "act.omegapos.com";
  if (url.protocol !== "https:" || !(s3 || own) || !/\.(jpe?g|png|webp)$/i.test(url.pathname)) return null;
  return url.href;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/<br\s*\/?>/gi, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

type RawItem = { ID?: unknown; ITEMNAME?: unknown; AITEMNAME?: unknown; ITEMDESCRIPTION?: unknown; AITEMDESCRIPTION?: unknown; PRICE?: unknown; PIC?: unknown };
type RawGroup = { GROUPNAME?: unknown; items?: RawItem[] };
type RawSection = { DESCRIPTION?: unknown; ADESCRIPTION?: unknown; groups?: RawGroup[] };

/**
 * Turns Omega's two answers (getRestaurantData: the restaurant; getRestaurantMenu: the dishes) into
 * a menu. Dishes without a name or a price above 0 are left out (Omega lists some "open price" items).
 */
export function parseOmegaMenu(slug: string, data: unknown, menu: unknown): OmegaMenu {
  const d = (data ?? {}) as { branch?: { OTHERNAME?: unknown }; brand?: { BRAND_NAME?: unknown }; currency?: { DESCRIPTION?: unknown; SYNBOL?: unknown } };
  const m = (menu ?? {}) as { menu?: RawSection[] };
  if (!Array.isArray(m.menu)) throw new Error("This Omega menu couldn't be read");
  const currencyLabel = text(d.currency?.DESCRIPTION, 20) || text(d.currency?.SYNBOL, 20);
  const seen = new Set<string>();
  const sections: OmegaMenu["sections"] = [];
  for (const s of m.menu) {
    const groups = Array.isArray(s.groups) ? s.groups : [];
    for (const g of groups) {
      // One group per section is the norm: name it after the section ("Hot Mezze | Leila's Fatteh").
      const sectionName = text(s.DESCRIPTION, 60) || text(s.ADESCRIPTION, 60);
      const name = groups.length > 1 ? `${sectionName} · ${text(g.GROUPNAME, 40)}` : sectionName || text(g.GROUPNAME, 60);
      const dishes: OmegaDish[] = [];
      for (const it of Array.isArray(g.items) ? g.items : []) {
        const id = String(it.ID ?? "").replace(/[^0-9A-Za-z]/g, "").slice(0, 40);
        const price = typeof it.PRICE === "number" ? it.PRICE : Number(it.PRICE);
        const dishName = text(it.ITEMNAME, 120) || text(it.AITEMNAME, 120);
        if (!id || seen.has(id) || !dishName || !(price > 0)) continue;
        seen.add(id);
        dishes.push({
          id,
          sku: `omega-${id}`,
          section: name || "Menu",
          name: dishName,
          // Some restaurants fill Omega's Arabic field with English: only real Arabic counts.
          nameAr: /[\u0600-\u06FF]/.test(text(it.AITEMNAME, 120)) ? text(it.AITEMNAME, 120) : null,
          description: text(it.ITEMDESCRIPTION, 1000) || text(it.AITEMDESCRIPTION, 1000) || null,
          price,
          photoUrl: omegaPhotoUrl(it.PIC),
        });
      }
      if (dishes.length) sections.push({ name: name || "Menu", dishes });
    }
  }
  return { slug, restaurantName: text(d.branch?.OTHERNAME, 120) || text(d.brand?.BRAND_NAME, 120) || slug, currency: omegaCurrency(currencyLabel), currencyLabel: currencyLabel || "?", sections };
}

/** Rows for the menu import (same columns as the CSV import), for the dishes the restaurant kept. */
export function omegaImportCsvRows(menu: OmegaMenu, keep: Set<string>) {
  return menu.sections.flatMap((s) =>
    s.dishes
      .filter((d) => keep.has(d.id))
      .map((d) => ({ sku: d.sku, category: s.name, item_name: d.name, description: d.description ?? "", price: String(d.price), currency: menu.currency ?? "" })),
  );
}
