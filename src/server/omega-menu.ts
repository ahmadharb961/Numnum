import "server-only";
import Papa from "papaparse";
import { OMEGA_HOST, omegaImportCsvRows, omegaPhotoUrl, omegaSlug, parseOmegaMenu, type OmegaMenu } from "@/lib/omega-menu";
import { autoMapColumns } from "@/lib/csv-import";
import { prisma } from "./db";
import { enqueue } from "./jobs";
import { processImage } from "./media";
import { attachImage, commitImport } from "./menu";
import { dishesWithoutPhoto } from "./menu-photo";

// Reads an Omega QR menu the way its own page does: open the page (Omega sets a session and an
// anti-forgery cookie), then ask for the restaurant and its menu. Only Omega's own site is ever
// contacted, and only for the restaurant in the link.

const TIMEOUT_MS = 15_000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const UA = "Mozilla/5.0 (compatible; numnum-menu-import/1.0; +https://numnum.me)";

export class OmegaError extends Error {}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const len = Number(res.headers.get("content-length") || 0);
  if (len > max) throw new OmegaError("The menu is too large to import");
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new OmegaError("The menu is too large to import");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function fetchOmegaMenu(slug: string): Promise<OmegaMenu> {
  const base = `https://${OMEGA_HOST}`;
  const page = await fetch(`${base}/${encodeURIComponent(slug)}`, { headers: { "user-agent": UA, accept: "text/html" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
  if (!page) throw new OmegaError("Omega's menu site didn't answer. Try again in a minute.");
  await page.body?.cancel().catch(() => {});
  if (page.status !== 200) throw new OmegaError("This menu link wasn't found on Omega");
  const cookies = page.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => /^(laravel_session|XSRF-TOKEN)=/.test(c));
  const xsrf = cookies.find((c) => c.startsWith("XSRF-TOKEN="))?.slice("XSRF-TOKEN=".length);
  if (!xsrf) throw new OmegaError("Omega's menu site didn't open a session. Try again in a minute.");

  const call = async (endpoint: string, body: object) => {
    const res = await fetch(`${base}/${endpoint}`, {
      method: "POST",
      headers: { "user-agent": UA, "content-type": "application/json;charset=UTF-8", accept: "application/json", cookie: cookies.join("; "), "x-xsrf-token": decodeURIComponent(xsrf), referer: `${base}/${slug}` },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    if (!res || res.status !== 200) throw new OmegaError("Omega's menu site didn't send the menu. Try again in a minute.");
    const raw = (await readCapped(res, MAX_JSON_BYTES)).toString("utf8");
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new OmegaError("This Omega menu couldn't be read");
    }
  };
  const data = await call("getRestaurantData", { customerid: slug, reviews: [], has_table: 0, is_load: true });
  // Omega answers 0 for a restaurant it doesn't know.
  if (!data || typeof data !== "object") throw new OmegaError("This menu link wasn't found on Omega");
  const menu = await call("getRestaurantMenu", { customerid: slug, has_table: 0 });
  try {
    return parseOmegaMenu(slug, data, menu);
  } catch (e) {
    throw new OmegaError((e as Error).message);
  }
}

/** One dish photo from Omega's storage (checked again here: only Omega's photo addresses). */
export async function fetchOmegaPhoto(url: string): Promise<Buffer | null> {
  const safe = omegaPhotoUrl(url);
  if (!safe) return null;
  const res = await fetch(safe, { headers: { "user-agent": UA }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
  if (!res || res.status !== 200 || !/^image\//.test(res.headers.get("content-type") || "image/")) return null;
  return readCapped(res, MAX_PHOTO_BYTES).catch(() => null);
}

// ───── Import into numnum ─────

export const MAX_PHOTOS_PER_IMPORT = 400;

export type OmegaPreview = OmegaMenu & {
  /** The restaurant's numnum currency; the menu can only be imported when it matches. */
  restaurantCurrency: string;
  currencyProblem: string | null;
  /** Omega dish ids already in this numnum menu (importing again updates them). */
  existingIds: string[];
};

function currencyProblem(menu: OmegaMenu, restaurantCurrency: string): string | null {
  if (!menu.currency) return `This menu's prices are in ${menu.currencyLabel}. numnum only supports USD and LBP for now.`;
  if (menu.currency !== restaurantCurrency) return `This menu's prices are in ${menu.currency}, but your numnum menu is in ${restaurantCurrency}. Change your restaurant currency in Settings first, or ask Omega to switch your menu.`;
  return null;
}

/** Reads the restaurant's Omega menu and says what importing it would do. Nothing is saved. */
export async function previewOmegaImport(restaurantId: string, link: string): Promise<OmegaPreview> {
  const slug = omegaSlug(link);
  if (!slug) throw new OmegaError("This isn't an Omega menu link. It should look like menu.omegasoftware.ca/your-restaurant");
  const [menu, restaurant] = await Promise.all([fetchOmegaMenu(slug), prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } })]);
  if (!menu.sections.length) throw new OmegaError("This Omega menu has no dishes with a price");
  const skus = menu.sections.flatMap((s) => s.dishes.map((d) => d.sku));
  const existing = await prisma.menuItem.findMany({ where: { restaurantId, sku: { in: skus, mode: "insensitive" } }, select: { sku: true } });
  const have = new Set(existing.map((e) => e.sku.toLowerCase()));
  return {
    ...menu,
    restaurantCurrency: restaurant.currency,
    currencyProblem: currencyProblem(menu, restaurant.currency),
    existingIds: menu.sections.flatMap((s) => s.dishes.filter((d) => have.has(d.sku.toLowerCase())).map((d) => d.id)),
  };
}

/**
 * Imports the dishes the restaurant kept. The menu is read again from Omega here (what the browser
 * sent is never trusted), then goes through the same import as a CSV file: dishes are matched by
 * SKU `omega-<id>`, so importing again updates prices instead of adding duplicates, and nothing is
 * ever deleted. Photos are copied afterwards in the background, only for dishes without a photo.
 */
export async function commitOmegaImport(restaurantId: string, userId: string, link: string, keepIds: string[]) {
  const slug = omegaSlug(link);
  if (!slug) throw new OmegaError("This isn't an Omega menu link");
  const keep = new Set(keepIds.map(String));
  if (!keep.size) throw new OmegaError("Choose at least one dish to import");
  const [menu, restaurant] = await Promise.all([fetchOmegaMenu(slug), prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } })]);
  const problem = currencyProblem(menu, restaurant.currency);
  if (problem) throw new OmegaError(problem);
  const rows = omegaImportCsvRows(menu, keep);
  if (!rows.length) throw new OmegaError("None of the chosen dishes are on this Omega menu anymore. Load the menu again.");
  const csv = Papa.unparse(rows);
  const res = await commitImport(restaurantId, userId, `Omega menu: ${menu.restaurantName}`, csv, autoMapColumns(Object.keys(rows[0])));
  const photos = menu.sections
    .flatMap((s) => s.dishes)
    .filter((d) => keep.has(d.id) && d.photoUrl)
    .slice(0, MAX_PHOTOS_PER_IMPORT)
    .map((d) => ({ sku: d.sku, url: d.photoUrl as string }));
  if (photos.length) await enqueue("import_photos", { restaurantId, userId, photos });
  const noPhoto = await dishesWithoutPhoto(restaurantId, rows.map((r) => r.sku), photos.map((p) => p.sku));
  return { ...res, photos: photos.length, noPhoto };
}

/** Background job: copy Omega's dish photos to numnum's storage, for dishes that have no photo yet. */
export async function importOmegaPhotos(payload: { restaurantId: string; userId?: string; photos: { sku: string; url: string }[] }) {
  return copyDishPhotos(payload, fetchOmegaPhoto);
}

/** Copies each dish's photo (fetched with `fetchPhoto`) to numnum's storage, only for dishes that have none yet. */
export async function copyDishPhotos(payload: { restaurantId: string; userId?: string; photos: { sku: string; url: string }[] }, fetchPhoto: (url: string) => Promise<Buffer | null>) {
  let added = 0;
  for (const p of (payload.photos ?? []).slice(0, MAX_PHOTOS_PER_IMPORT)) {
    const item = await prisma.menuItem.findFirst({ where: { restaurantId: payload.restaurantId, sku: p.sku }, select: { id: true, _count: { select: { images: true } } } });
    if (!item || item._count.images > 0) continue;
    const buf = await fetchPhoto(p.url);
    if (!buf) continue;
    try {
      const asset = await processImage(buf, { restaurantId: payload.restaurantId, originalName: `${p.sku}.jpg`, uploadedById: payload.userId });
      await attachImage(payload.restaurantId, item.id, asset.id, { makeMain: true });
      added++;
    } catch (e) {
      // One bad photo never stops the others.
      console.warn("[menu-photos]", p.sku, (e as Error).message);
    }
  }
  return added;
}
