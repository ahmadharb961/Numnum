import "server-only";
import Papa from "papaparse";
import { autoMapColumns } from "@/lib/csv-import";
import { parseJsonLd, parseShopify, parseShopifyAtom, shopifyJsProduct, sitemapProductLinks, parseWooCommerce, siteName, type WebMenu } from "@/lib/web-menu";
import { prisma } from "./db";
import { enqueue } from "./jobs";
import { commitImport } from "./menu";
import { dishesWithoutPhoto } from "./menu-photo";
import { copyDishPhotos, MAX_PHOTOS_PER_IMPORT } from "./omega-menu";
import { safeFetch, SafeFetchError, type FetchedPage } from "./safe-fetch";

/**
 * A restaurant's own website as a menu source, read exactly when the site publishes its products as
 * data: Shopify (/products.json), WooCommerce (the public Store API) or a schema.org menu in the
 * page. Every request goes through safeFetch (public addresses only, size and time limits).
 */

export class WebMenuError extends Error {}
/** The site was opened but has no menu we can read exactly (the caller may try AI instead). */
export class NoWebMenu extends WebMenuError {}

const MAX_SHOPIFY_PAGES = 8; // 250 products each
const MAX_WOO_PAGES = 20; // 100 products each
const MAX_SITEMAP_PRODUCTS = 300;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

type Fetch = (url: string, opts?: { maxBytes?: number; timeoutMs?: number }) => Promise<FetchedPage>;

function normalize(link: string): URL {
  const raw = link.trim();
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new WebMenuError("This isn't a valid link");
  }
}

async function text(fetchPage: Fetch, url: string): Promise<string | null> {
  try {
    return (await fetchPage(url, { maxBytes: 5 * 1024 * 1024 })).body.toString("utf8");
  } catch {
    return null;
  }
}

/** Every product of a Shopify store, read one by one (/products/<handle>.js) from its product sitemap. */
async function shopifyFromSitemap(fetchPage: Fetch, origin: string): Promise<unknown[]> {
  const index = await text(fetchPage, `${origin}/sitemap.xml`);
  if (!index) return [];
  const maps = [...index.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)]
    .map((m) => m[1].replace(/&amp;/g, "&"))
    .filter((u) => u.startsWith(`${origin}/sitemap_products_`))
    .slice(0, 5);
  const links: string[] = [];
  for (const map of maps) {
    const xml = await text(fetchPage, map);
    if (xml) for (const l of sitemapProductLinks(xml, origin)) if (links.length < MAX_SITEMAP_PRODUCTS && !links.includes(l)) links.push(l);
  }
  const products: unknown[] = [];
  let next = 0;
  let failures = 0;
  const worker = async () => {
    while (next < links.length && failures < 5) {
      const link = links[next++];
      const p = shopifyJsProduct(await json(fetchPage, `${link.split(/[?#]/)[0]}.js`));
      if (p) products.push(p);
      else failures++;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  // A store that starts refusing part-way would give a menu with dishes silently missing.
  return failures >= 5 ? [] : products;
}

/** Fetches and parses JSON. On failure returns null and, when the site answered, its HTTP status. */
async function json(fetchPage: Fetch, url: string, failed?: { status?: number }): Promise<unknown | null> {
  try {
    const page = await fetchPage(url, { maxBytes: 10 * 1024 * 1024 });
    return JSON.parse(page.body.toString("utf8"));
  } catch (e) {
    if (failed && e instanceof SafeFetchError) failed.status = e.status;
    return null;
  }
}

/** Reads the menu from the website. Throws NoWebMenu when the site has none we can read exactly. */
export async function fetchWebMenu(link: string, fetchPage: Fetch = safeFetch): Promise<WebMenu> {
  const start = normalize(link);
  let page: FetchedPage;
  try {
    page = await fetchPage(start.href);
  } catch (e) {
    throw new WebMenuError(e instanceof SafeFetchError ? e.message : "This link couldn't be opened. Check it and try again.");
  }
  const url = new URL(page.url);
  const origin = url.origin;
  const host = url.hostname.replace(/^www\./, "");
  const html = page.contentType.includes("html") ? page.body.toString("utf8") : "";
  const name = siteName(html) || host;

  // Shopify themes don't always show it in the page (newer ones load images from /cdn/shop/ on the
  // store's own domain), so every site gets one /products.json try: it's a 404 on anything else.
  {
    // A collection link (/collections/menu) imports just that collection.
    const collection = url.pathname.match(/^\/collections\/([^/?#]+)/)?.[1];
    const base = collection ? `${origin}/collections/${collection}/products.json` : `${origin}/products.json`;
    const pages: unknown[] = [];
    const failed: { status?: number } = {};
    for (let n = 1; n <= MAX_SHOPIFY_PAGES; n++) {
      const data = (await json(fetchPage, `${base}?limit=250&page=${n}`, n === 1 ? failed : undefined)) as { products?: unknown[] } | null;
      if (!data?.products?.length) break;
      pages.push(data);
      if (data.products.length < 250) break;
    }
    if (pages.length) {
      const cart = (await json(fetchPage, `${origin}/cart.js`)) as { currency?: unknown } | null;
      const menu = parseShopify(pages, host, name, typeof cart?.currency === "string" ? cart.currency : null);
      if (menu.sections.length) return menu;
    }
    // Some stores refuse /products.json to shared server addresses (HTTP 429). Their Atom feed
    // carries the same products, 25 a page.
    const isShopify = /cdn\.shopify\.com|\/cdn\/shop\/|Shopify\.theme|myshopify\.com/i.test(html) || host.endsWith(".myshopify.com");
    if (!pages.length && (isShopify || (failed.status && failed.status !== 404))) {
      // First every product through the product sitemap and each product's own .js answer…
      if (!collection) {
        const products = await shopifyFromSitemap(fetchPage, origin);
        if (products.length) {
          const cart = (await json(fetchPage, `${origin}/cart.js`)) as { currency?: unknown } | null;
          const menu = parseShopify([{ products }], host, name, typeof cart?.currency === "string" ? cart.currency : null);
          if (menu.sections.length) return menu;
        }
      }
      // …otherwise the Atom feed (only the newest 25 products of the store or collection).
      const atomBase = collection ? `${origin}/collections/${collection}.atom` : `${origin}/collections/all.atom`;
      const feeds: string[] = [];
      const xml = await text(fetchPage, atomBase);
      if (xml && /<entry>/i.test(xml)) feeds.push(xml);
      if (feeds.length) {
        const menu = parseShopifyAtom(feeds, host, name);
        if (menu.sections.length) return menu;
      }
    }
    if (!pages.length && isShopify && failed.status && failed.status !== 404) {
      throw new WebMenuError(`This Shopify store didn't let us read its products (it answered ${failed.status}). Try again in a few minutes, or use photos, a PDF or a CSV file.`);
    }
  }

  if (/woocommerce|wp-content|wp-json/i.test(html)) {
    const pages: unknown[] = [];
    for (let n = 1; n <= MAX_WOO_PAGES; n++) {
      const data = await json(fetchPage, `${origin}/wp-json/wc/store/v1/products?per_page=100&page=${n}`);
      if (!Array.isArray(data) || !data.length) break;
      pages.push(data);
      if (data.length < 100) break;
    }
    if (pages.length) {
      const menu = parseWooCommerce(pages, host, name);
      if (menu.sections.length) return menu;
    }
  }

  const ld = html ? parseJsonLd(html, host) : null;
  if (ld) return { ...ld, restaurantName: ld.restaurantName || name };
  throw new NoWebMenu("This website doesn't list its menu in a way we can read exactly.");
}

export type WebPreview = WebMenu & { restaurantCurrency: string; currencyProblem: string | null; currencyGuessed: boolean; existingIds: string[] };

/** The menu's currency check: a site that doesn't say is assumed to use the restaurant's currency. */
function withCurrency(menu: WebMenu, restaurantCurrency: string) {
  const guessed = menu.currencyLabel === "?" && (restaurantCurrency === "USD" || restaurantCurrency === "LBP");
  const currency = guessed ? (restaurantCurrency as "USD" | "LBP") : menu.currency;
  let currencyProblem: string | null = null;
  if (!currency) currencyProblem = `This menu's prices are in ${menu.currencyLabel}. numnum only supports USD and LBP for now.`;
  else if (currency !== restaurantCurrency) currencyProblem = `This menu's prices are in ${currency}, but your numnum menu is in ${restaurantCurrency}. Change your restaurant currency in Settings first.`;
  return { ...menu, currency, currencyGuessed: guessed, currencyProblem };
}

/** Reads the website's menu and says what importing it would do. Nothing is saved. */
export async function previewWebImport(restaurantId: string, link: string, fetchPage: Fetch = safeFetch): Promise<WebPreview> {
  const [menu, restaurant] = await Promise.all([fetchWebMenu(link, fetchPage), prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } })]);
  const skus = menu.sections.flatMap((s) => s.dishes.map((d) => d.sku));
  const existing = await prisma.menuItem.findMany({ where: { restaurantId, sku: { in: skus, mode: "insensitive" } }, select: { sku: true } });
  const have = new Set(existing.map((e) => e.sku.toLowerCase()));
  return {
    ...withCurrency(menu, restaurant.currency),
    restaurantCurrency: restaurant.currency,
    existingIds: menu.sections.flatMap((s) => s.dishes.filter((d) => have.has(d.sku.toLowerCase())).map((d) => d.id)),
  };
}

/**
 * Imports the dishes the restaurant kept. The site is read again here (what the browser sent is
 * never trusted) and goes through the same import as a CSV: matched by SKU (shop-/woo-/web-<id>),
 * so importing again updates prices, and nothing is ever deleted. Photos are copied afterwards.
 */
export async function commitWebImport(restaurantId: string, userId: string, link: string, keepIds: string[], fetchPage: Fetch = safeFetch) {
  const keep = new Set(keepIds.map(String));
  if (!keep.size) throw new WebMenuError("Choose at least one dish to import");
  const [raw, restaurant] = await Promise.all([fetchWebMenu(link, fetchPage), prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } })]);
  const menu = withCurrency(raw, restaurant.currency);
  if (menu.currencyProblem) throw new WebMenuError(menu.currencyProblem);
  const kept = menu.sections.flatMap((s) => s.dishes.filter((d) => keep.has(d.id)).map((d) => ({ ...d, section: s.name })));
  if (!kept.length) throw new WebMenuError("None of the chosen dishes are on this website anymore. Load the menu again.");
  const rows = kept.map((d) => ({ sku: d.sku, category: d.section, item_name: d.name, description: d.description ?? "", ingredients: d.ingredients ?? "", price: String(d.price), currency: menu.currency ?? "" }));
  const res = await commitImport(restaurantId, userId, `Website menu: ${menu.host}`.slice(0, 120), Papa.unparse(rows), autoMapColumns(Object.keys(rows[0])));
  const photos = kept
    .filter((d) => d.photoUrl)
    .slice(0, MAX_PHOTOS_PER_IMPORT)
    .map((d) => ({ sku: d.sku, url: d.photoUrl as string }));
  if (photos.length) await enqueue("import_photos", { source: "web", restaurantId, userId, photos });
  const noPhoto = await dishesWithoutPhoto(restaurantId, rows.map((r) => r.sku), photos.map((p) => p.sku));
  return { ...res, photos: photos.length, noPhoto };
}

/** A website's dish photo, through the same private-address guard; anything that isn't an image is skipped. */
async function fetchWebPhoto(url: string): Promise<Buffer | null> {
  if (!/^https:\/\//i.test(url)) return null;
  try {
    const page = await safeFetch(url, { maxBytes: MAX_PHOTO_BYTES, timeoutMs: 15_000 });
    return page.contentType.startsWith("image/") ? page.body : null;
  } catch {
    return null;
  }
}

/** Background job: copy the website's dish photos to numnum's storage, for dishes with no photo yet. */
export async function importWebPhotos(payload: { restaurantId: string; userId?: string; photos: { sku: string; url: string }[] }) {
  return copyDishPhotos(payload, fetchWebPhoto);
}
