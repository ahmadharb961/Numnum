import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import Papa from "papaparse";
import sharp from "sharp";
import { autoMapColumns } from "@/lib/csv-import";
import { looksLikeMenuText, MAX_MENU_PHOTOS, MAX_PHOTO_READS_PER_DAY, MENU_PHOTO_PROMPT, MENU_PHOTO_SCHEMA, menuFromPhotoReply, menuPdfLink, menuPhotoReply, pageText, photoImportDishes, type MenuPhotoReply } from "@/lib/menu-photo";
import { audit } from "./audit";
import { prisma } from "./db";
import { commitImport } from "./menu";
import { safeFetch, SafeFetchError } from "./safe-fetch";

// Importing a menu that numnum can't read exactly (unlike Omega): photos of the printed menu, a PDF,
// or a menu web page. Claude reads it and lists the dishes; the restaurant checks them in the
// preview before anything is saved.

export class MenuPhotoError extends Error {}

export const menuPhotoAvailable = () => !!process.env.ANTHROPIC_API_KEY;

const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** What Claude is given: photos (JPEG, base64), a PDF (base64), or the text of a web page. */
export type MenuPart = { kind: "image"; data: string } | { kind: "pdf"; data: string } | { kind: "text"; data: string; url: string };
/**
 * Which Claude model reads menus: MENU_AI_MODEL in the hosting settings, "haiku" (default: cheapest,
 * a cent or two per menu) or "opus" (most accurate on hard photos, ~10–40 cents per menu).
 */
export function menuModel(setting = process.env.MENU_AI_MODEL): "claude-haiku-5-5" | "claude-opus-5-5" {
  return setting?.trim().toLowerCase() === "opus" ? "claude-opus-5-5" : "claude-haiku-5-5";
}

/** Photos as Claude reads them best: upright JPEG, long side at most 1568 px. Anything that isn't an image is refused. */
async function preparePhoto(buf: Buffer): Promise<string> {
  if (buf.byteLength > MAX_PHOTO_BYTES) throw new MenuPhotoError("A photo is larger than 15 MB");
  try {
    const out = await sharp(buf, { failOn: "error" }).rotate().resize({ width: 1568, height: 1568, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    return out.toString("base64");
  } catch {
    throw new MenuPhotoError("One of the photos couldn't be opened. Use JPG or PNG photos.");
  }
}

/** The call to Claude. Separate so tests can replace it. */
export type ReadMenu = (parts: MenuPart[]) => Promise<MenuPhotoReply>;

function describe(parts: MenuPart[]) {
  const n = parts.filter((p) => p.kind === "image").length;
  if (parts.some((p) => p.kind === "pdf")) return "This is our menu as a PDF. List every dish with its price.";
  if (parts.some((p) => p.kind === "text")) return "This is the text of our menu's web page. List every dish with its price.";
  return `These are ${n} photo(s) of our menu. List every dish with its price.`;
}

export const askClaude: ReadMenu = async (parts) => {
  const client = new Anthropic();
  const model = menuModel();
  let msg;
  try {
    msg = await client.beta.messages
      .stream({
        model,
        max_tokens: 32000,
        // Reading a menu is careful copying, not hard reasoning: low effort is faster and cheaper.
        output_config: { effort: "low", format: { type: "json_schema", schema: MENU_PHOTO_SCHEMA } },
        // On Opus, if the model declines, the API retries on a fallback model inside the same call
        // (Haiku has no server-side fallback).
        ...(model === "claude-opus-5-5" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        system: MENU_PHOTO_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              ...parts.map((p) =>
                p.kind === "image"
                  ? { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: p.data } }
                  : p.kind === "pdf"
                    ? { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: p.data } }
                    : { type: "document" as const, title: p.url.slice(0, 200), source: { type: "text" as const, media_type: "text/plain" as const, data: p.data } },
              ),
              { type: "text", text: describe(parts) },
            ],
          },
        ],
      })
      .finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new MenuPhotoError("The menu reader is busy. Try again in a minute.");
    if (e instanceof Anthropic.AuthenticationError) throw new MenuPhotoError("Reading menu photos isn't set up yet.");
    if (e instanceof Anthropic.BadRequestError && parts.some((p) => p.kind === "pdf")) throw new MenuPhotoError("This PDF couldn't be read. Send a PDF with only the menu pages (up to 100 pages), or take photos instead.");
    console.error("[menu-photo]", e);
    throw new MenuPhotoError("The menu couldn't be read right now. Try again in a minute.");
  }
  if (msg.stop_reason === "refusal") throw new MenuPhotoError("These photos couldn't be read as a menu.");
  if (msg.stop_reason === "max_tokens") throw new MenuPhotoError("This menu is too long to read at once. Send fewer photos at a time.");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  try {
    return menuPhotoReply.parse(JSON.parse(text));
  } catch {
    throw new MenuPhotoError("The menu couldn't be read right now. Try again in a minute.");
  }
};

/** Reads the menu and returns the dishes for the preview. Nothing is saved to the menu. */
async function readMenu(restaurantId: string, userId: string, getParts: () => Promise<MenuPart[]>, read: ReadMenu, source: string) {
  if (!menuPhotoAvailable()) throw new MenuPhotoError("Reading menu photos isn't available yet.");
  const since = new Date(Date.now() - 24 * 3600_000);
  const used = await prisma.auditLog.count({ where: { action: "menu.photo_read", entityType: "restaurant", entityId: restaurantId, createdAt: { gte: since } } });
  if (used >= MAX_PHOTO_READS_PER_DAY) throw new MenuPhotoError("You've read your menu photos many times today. Try again tomorrow, or edit the dishes by hand.");
  const parts = await getParts();
  const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } });
  // Counted before the call: a failed read still cost money.
  await audit({ actorId: userId, action: "menu.photo_read", entityType: "restaurant", entityId: restaurantId, data: { source, parts: parts.length } });
  const menu = menuFromPhotoReply(await read(parts), restaurant.currency);
  if (!menu.sections.length) throw new MenuPhotoError("No dishes with prices were found in these photos. Take them straight on, in good light, with the prices visible.");
  const skus = menu.sections.flatMap((s) => s.dishes.map((d) => d.sku));
  const existing = await prisma.menuItem.findMany({ where: { restaurantId, sku: { in: skus, mode: "insensitive" } }, select: { sku: true } });
  const have = new Set(existing.map((e) => e.sku.toLowerCase()));
  let currencyProblem: string | null = null;
  if (!menu.currency) currencyProblem = `This menu's prices are in ${menu.currencyLabel}. numnum only supports USD and LBP for now.`;
  else if (menu.currency !== restaurant.currency) currencyProblem = `This menu's prices are in ${menu.currency}, but your numnum menu is in ${restaurant.currency}. Change your restaurant currency in Settings first.`;
  return {
    ...menu,
    restaurantCurrency: restaurant.currency,
    currencyProblem,
    existingIds: menu.sections.flatMap((s) => s.dishes.filter((d) => have.has(d.sku.toLowerCase())).map((d) => d.id)),
  };
}

export async function readMenuPhotos(restaurantId: string, userId: string, files: Buffer[], read: ReadMenu = askClaude) {
  if (!files.length) throw new MenuPhotoError("Add at least one photo of your menu");
  if (files.length > MAX_MENU_PHOTOS) throw new MenuPhotoError(`Send at most ${MAX_MENU_PHOTOS} photos at a time`);
  return readMenu(restaurantId, userId, async () => Promise.all(files.map(async (f) => ({ kind: "image" as const, data: await preparePhoto(f) }))), read, "photos");
}

function pdfPart(buf: Buffer): MenuPart {
  if (buf.byteLength > MAX_PDF_BYTES) throw new MenuPhotoError("The PDF is larger than 20 MB. Send only the menu pages, or take photos instead.");
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MenuPhotoError("This file isn't a PDF");
  return { kind: "pdf", data: buf.toString("base64") };
}

export async function readMenuPdf(restaurantId: string, userId: string, file: Buffer, read: ReadMenu = askClaude) {
  return readMenu(restaurantId, userId, async () => [pdfPart(file)], read, "pdf");
}

/** Any menu link that isn't Omega: a web page, a PDF, or a photo. Opened with the private-address guard. */
export async function readMenuLink(restaurantId: string, userId: string, link: string, read: ReadMenu = askClaude, fetchPage = safeFetch) {
  const url = /^https?:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`;
  const open = async (u: string) => {
    try {
      return await fetchPage(u);
    } catch (e) {
      throw new MenuPhotoError(e instanceof SafeFetchError ? e.message : "This link couldn't be opened. Check it and try again.");
    }
  };
  return readMenu(
    restaurantId,
    userId,
    async () => {
      const page = await open(url);
      if (page.contentType.includes("application/pdf") || page.body.subarray(0, 5).toString("latin1") === "%PDF-") return [pdfPart(page.body)];
      if (page.contentType.startsWith("image/")) return [{ kind: "image", data: await preparePhoto(page.body) }];
      const html = page.body.toString("utf8");
      const text = pageText(html);
      if (looksLikeMenuText(text)) return [{ kind: "text", data: text, url: page.url }];
      // Many sites only link to their menu as a PDF.
      const pdf = menuPdfLink(html, page.url);
      if (pdf) return [pdfPart((await open(pdf)).body)];
      throw new MenuPhotoError("The menu on this page couldn't be read (it's loaded in a way we can't see). Take photos of the menu or upload its PDF instead.");
    },
    read,
    "link",
  );
}

/** Imports the dishes the restaurant checked (and maybe corrected) in the preview, in the restaurant's currency. */
export async function commitPhotoImport(restaurantId: string, userId: string, input: unknown, label = "Menu photos") {
  const parsed = photoImportDishes.safeParse(input);
  if (!parsed.success) throw new MenuPhotoError(parsed.error.issues[0]?.message || "Check the dishes and try again");
  const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } });
  const rows = parsed.data.map((d) => ({ sku: d.sku, category: d.section, item_name: d.name, description: d.description ?? "", price: String(d.price), currency: restaurant.currency }));
  const res = await commitImport(restaurantId, userId, label.slice(0, 120), Papa.unparse(rows), autoMapColumns(Object.keys(rows[0])));
  return { ...res, photos: 0, noPhoto: await dishesWithoutPhoto(restaurantId, rows.map((r) => r.sku)) };
}

/** How many of these dishes still have no photo (after an import), for the "add photos" notice. */
export async function dishesWithoutPhoto(restaurantId: string, skus: string[], comingSoon: string[] = []) {
  const coming = new Set(comingSoon);
  const items = await prisma.menuItem.findMany({ where: { restaurantId, sku: { in: skus }, archived: false, images: { none: {} } }, select: { sku: true } });
  return items.filter((i) => !coming.has(i.sku)).length;
}
