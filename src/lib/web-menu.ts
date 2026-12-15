// Menus from a restaurant's own website, read exactly (no AI) when the site publishes them as data:
// Shopify stores (/products.json), WooCommerce stores (the public Store API) and any site with a
// schema.org menu or product list in its page (JSON-LD). Pure functions only: see
// server/web-menu.ts for the fetching.

import type { OmegaDish, OmegaMenu } from "./omega-menu";
import { omegaCurrency } from "./omega-menu";

export type WebSource = "shopify" | "woocommerce" | "schema";

export type WebMenu = OmegaMenu & { source: WebSource; host: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** HTML (a product description) → plain text, keeping line breaks between blocks. */
export function htmlToText(html: unknown, max = 1000): string {
  if (typeof html !== "string") return "";
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : " ";
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, max)
    .trim();
}

/** A description's "Ingredients: …" line becomes the dish's ingredients; the rest stays its description. */
export function splitIngredients(text: string): { description: string | null; ingredients: string | null } {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => /^(ingredients|contains|المكونات|مكونات)\s*[:：-]/i.test(l));
  if (i < 0) return { description: text || null, ingredients: null };
  const ingredients = lines[i].replace(/^[^:：-]+[:：-]\s*/, "").trim();
  const rest = [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n").trim();
  return { description: rest || null, ingredients: ingredients.slice(0, 1000) || null };
}

const str = (v: unknown, max = 120) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const httpsUrl = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  const u = s.startsWith("//") ? `https:${s}` : s;
  return /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null;
};
const hasArabic = (s: string) => /[؀-ۿ]/.test(s);

function dish(source: WebSource, id: string, section: string, name: string, descriptionHtml: unknown, price: number, photo: unknown): OmegaDish | null {
  if (!name || !(price > 0) || !Number.isFinite(price)) return null;
  const safeId = String(id).replace(/[^\p{L}\p{N}-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!safeId) return null;
  const { description, ingredients } = splitIngredients(htmlToText(descriptionHtml));
  const prefix = source === "shopify" ? "shop" : source === "woocommerce" ? "woo" : "web";
  return {
    id: `${prefix}-${safeId}`,
    sku: `${prefix}-${safeId}`,
    section: section || "Menu",
    name,
    nameAr: hasArabic(name) ? name : null,
    description,
    ingredients,
    price: Math.round(price * 100) / 100,
    photoUrl: httpsUrl(photo),
  };
}

function group(dishes: (OmegaDish | null)[]): OmegaMenu["sections"] {
  const sections: OmegaMenu["sections"] = [];
  const seen = new Set<string>();
  for (const d of dishes) {
    if (!d || seen.has(d.sku)) continue;
    seen.add(d.sku);
    const s = sections.find((x) => x.name === d.section);
    if (s) s.dishes.push(d);
    else sections.push({ name: d.section, dishes: [d] });
  }
  return sections;
}

function currencyOf(label: string | null | undefined) {
  const l = (label ?? "").trim();
  return { currency: l ? omegaCurrency(l) : null, currencyLabel: l || "?" };
}

// ───── Shopify ─────

/** /products.json of a Shopify store (one or more pages) → the menu. `currency` comes from /cart.js. */
export function parseShopify(pages: unknown[], host: string, storeName: string, currency: string | null): WebMenu {
  const dishes: (OmegaDish | null)[] = [];
  for (const page of pages) {
    const products = (page as { products?: unknown[] })?.products;
    if (!Array.isArray(products)) continue;
    for (const raw of products) {
      const p = raw as { id?: unknown; title?: unknown; body_html?: unknown; product_type?: unknown; variants?: { price?: unknown; available?: unknown }[]; images?: { src?: unknown }[] };
      const prices = (p.variants ?? []).map((v) => Number(v?.price)).filter((n) => n > 0);
      const price = prices.length ? Math.min(...prices) : 0;
      dishes.push(dish("shopify", String(p.id ?? ""), str(p.product_type, 60), str(p.title), p.body_html, price, p.images?.[0]?.src));
    }
  }
  return { slug: "", source: "shopify", host, restaurantName: storeName, ...currencyOf(currency), sections: group(dishes) };
}

/** A Shopify product's /products/<handle>.js answer (prices in cents) → the /products.json shape. */
export function shopifyJsProduct(raw: unknown): unknown {
  const p = raw as { id?: unknown; title?: unknown; description?: unknown; type?: unknown; variants?: { price?: unknown }[]; featured_image?: unknown; images?: unknown[] };
  if (!p || typeof p !== "object" || p.id == null) return null;
  return {
    id: p.id,
    title: p.title,
    body_html: p.description,
    product_type: p.type,
    variants: (p.variants ?? []).map((v) => ({ price: Number(v?.price) / 100 })),
    images: [{ src: p.featured_image ?? p.images?.[0] }],
  };
}

/** Product page links from a Shopify product sitemap (sitemap_products_N.xml). */
export function sitemapProductLinks(xml: string, origin: string): string[] {
  const out: string[] = [];
  for (const [, loc] of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const href = loc.replace(/&amp;/g, "&");
    if (href.startsWith(`${origin}/products/`) && !out.includes(href)) out.push(href);
  }
  return out;
}

/** One XML element's text: CDATA as is, otherwise with the XML entities decoded. */
function xmlText(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return "";
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1];
  return m[1].replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, e: string) => ENTITIES[e] ?? "&");
}

/**
 * Shopify's Atom feed (/collections/all.atom, 25 products a page) → the menu. Used when a store
 * refuses /products.json (bot protection on shared server addresses). Same SKUs as the JSON feed.
 */
export function parseShopifyAtom(pages: string[], host: string, storeName: string): WebMenu {
  const dishes: (OmegaDish | null)[] = [];
  let code: string | null = null;
  for (const xml of pages) {
    for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
      const id = xmlText(entry, "id").match(/\/products\/(\d+)/)?.[1] ?? "";
      const prices: number[] = [];
      for (const [, cur, amount] of entry.matchAll(/<s:price(?:\s+currency="([^"]*)")?[^>]*>([^<]*)<\/s:price>/gi)) {
        const n = Number(amount.trim());
        if (n > 0) prices.push(n);
        if (cur) code ??= cur;
      }
      // The summary is a small table: the photo and "Vendor / Type / Price", then the description.
      const summary = xmlText(entry, "summary");
      const photo = summary.match(/<img[^>]+src="([^"]+)"/i)?.[1];
      const description = summary.match(/<td[^>]*colspan="2"[^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? (/<table/i.test(summary) ? "" : summary);
      const name = htmlToText(xmlText(entry, "title"), 120);
      dishes.push(dish("shopify", id, htmlToText(xmlText(entry, "s:type"), 60), name, description, prices.length ? Math.min(...prices) : 0, photo));
    }
  }
  return { slug: "", source: "shopify", host, restaurantName: storeName, ...currencyOf(code), sections: group(dishes) };
}

// ───── WooCommerce (Store API: /wp-json/wc/store/v1/products) ─────

export function parseWooCommerce(pages: unknown[], host: string, storeName: string): WebMenu {
  const dishes: (OmegaDish | null)[] = [];
  let code: string | null = null;
  for (const page of pages) {
    if (!Array.isArray(page)) continue;
    for (const raw of page) {
      const p = raw as { id?: unknown; name?: unknown; description?: unknown; short_description?: unknown; prices?: { price?: unknown; currency_code?: unknown; currency_minor_unit?: unknown }; images?: { src?: unknown }[]; categories?: { name?: unknown }[] };
      const minor = Number(p.prices?.currency_minor_unit ?? 2);
      const price = Number(p.prices?.price) / 10 ** (Number.isFinite(minor) ? minor : 2);
      if (typeof p.prices?.currency_code === "string") code ??= p.prices.currency_code;
      const desc = str(p.short_description, 4000) || p.description;
      dishes.push(dish("woocommerce", String(p.id ?? ""), htmlToText(str(p.categories?.[0]?.name, 200), 60), htmlToText(str(p.name, 400), 120), desc, price, p.images?.[0]?.src));
    }
  }
  return { slug: "", source: "woocommerce", host, restaurantName: storeName, ...currencyOf(code), sections: group(dishes) };
}

// ───── schema.org JSON-LD (Menu / MenuSection / MenuItem / Product) ─────

/** Every JSON-LD block in a page, parsed (broken blocks are skipped). */
export function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      out.push(JSON.parse(m[1].trim()));
    } catch {
      // a site's broken JSON-LD block: ignore it
    }
  }
  return out;
}

type Ld = Record<string, unknown>;
const types = (o: Ld) => [o["@type"]].flat().map(String);
const list = (v: unknown): Ld[] => (Array.isArray(v) ? v : v && typeof v === "object" ? [v] : []).filter((x): x is Ld => !!x && typeof x === "object");
const image = (v: unknown): unknown => (Array.isArray(v) ? image(v[0]) : v && typeof v === "object" ? (v as Ld).url ?? (v as Ld).contentUrl : v);

function offerPrice(offers: unknown): { price: number; currency: string | null } {
  for (const o of list(offers)) {
    const p = Number(String(o.price ?? o.lowPrice ?? "").replace(",", "."));
    if (p > 0) return { price: p, currency: typeof o.priceCurrency === "string" ? o.priceCurrency : null };
  }
  return { price: 0, currency: null };
}

export function parseJsonLd(html: string, host: string): WebMenu | null {
  const dishes: (OmegaDish | null)[] = [];
  let currency: string | null = null;
  let name = "";
  let n = 0;
  const item = (o: Ld, section: string) => {
    const { price, currency: c } = offerPrice(o.offers);
    currency ??= c;
    const title = str(o.name);
    const id = str(o.sku ?? o.productID ?? o["@id"], 60).replace(/^.*[#/]/, "") || `${title}-${++n}`;
    dishes.push(dish("schema", id, section, title, o.description, price, image(o.image)));
  };
  const walk = (o: Ld, section: string, depth: number) => {
    if (depth > 6) return;
    const t = types(o);
    if (t.includes("Restaurant") || t.includes("FoodEstablishment") || t.includes("Organization") || t.includes("Store")) name ||= str(o.name);
    if (t.includes("MenuItem") || t.includes("Product")) return item(o, section);
    const here = t.includes("MenuSection") ? str(o.name, 60) || section : section;
    for (const k of ["@graph", "hasMenu", "menu", "hasMenuSection", "hasMenuItem", "itemListElement", "item", "mainEntity", "makesOffer", "itemOffered"]) for (const child of list(o[k])) walk(child, here, depth + 1);
  };
  for (const block of jsonLdBlocks(html)) for (const o of list(block)) walk(o, "Menu", 0);
  const sections = group(dishes);
  if (!sections.length) return null;
  return { slug: "", source: "schema", host, restaurantName: name, ...currencyOf(currency), sections };
}

/** The site's name from its page (og:site_name, then <title>). */
export function siteName(html: string): string {
  const og = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i)?.[1];
  const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  return htmlToText(og || title || "", 120).split("\n")[0];
}
