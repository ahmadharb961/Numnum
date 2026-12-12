import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import Papa from "papaparse";
import sharp from "sharp";
import { autoMapColumns } from "@/lib/csv-import";
import { MAX_MENU_PHOTOS, MAX_PHOTO_READS_PER_DAY, MENU_PHOTO_PROMPT, MENU_PHOTO_SCHEMA, menuFromPhotoReply, menuPhotoReply, photoImportDishes, type MenuPhotoReply } from "@/lib/menu-photo";
import { audit } from "./audit";
import { prisma } from "./db";
import { commitImport } from "./menu";

// Importing a menu from photos of the printed menu: Claude reads the photos and lists the dishes;
// the restaurant checks them in the preview before anything is saved.

export class MenuPhotoError extends Error {}

export const menuPhotoAvailable = () => !!process.env.ANTHROPIC_API_KEY;

const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const MODEL = "claude-opus-5-5";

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
export type ReadMenu = (photos: string[]) => Promise<MenuPhotoReply>;

export const askClaude: ReadMenu = async (photos) => {
  const client = new Anthropic();
  let msg;
  try {
    msg = await client.beta.messages
      .stream({
        model: MODEL,
        max_tokens: 32000,
        // Reading a menu is careful copying, not hard reasoning: low effort is faster and cheaper.
        output_config: { effort: "low", format: { type: "json_schema", schema: MENU_PHOTO_SCHEMA } },
        // If the model declines, the API retries on a fallback model inside the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: MENU_PHOTO_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              ...photos.map((data) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } })),
              { type: "text", text: `These are ${photos.length} photo(s) of our menu. List every dish with its price.` },
            ],
          },
        ],
      })
      .finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new MenuPhotoError("The menu reader is busy. Try again in a minute.");
    if (e instanceof Anthropic.AuthenticationError) throw new MenuPhotoError("Reading menu photos isn't set up yet.");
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

/** Reads the photos and returns the dishes for the preview. Nothing is saved to the menu. */
export async function readMenuPhotos(restaurantId: string, userId: string, files: Buffer[], read: ReadMenu = askClaude) {
  if (!menuPhotoAvailable()) throw new MenuPhotoError("Reading menu photos isn't available yet.");
  if (!files.length) throw new MenuPhotoError("Add at least one photo of your menu");
  if (files.length > MAX_MENU_PHOTOS) throw new MenuPhotoError(`Send at most ${MAX_MENU_PHOTOS} photos at a time`);
  const since = new Date(Date.now() - 24 * 3600_000);
  const used = await prisma.auditLog.count({ where: { action: "menu.photo_read", entityType: "restaurant", entityId: restaurantId, createdAt: { gte: since } } });
  if (used >= MAX_PHOTO_READS_PER_DAY) throw new MenuPhotoError("You've read your menu photos many times today. Try again tomorrow, or edit the dishes by hand.");
  const photos: string[] = [];
  for (const f of files) photos.push(await preparePhoto(f));
  const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } });
  // Counted before the call: a failed read still cost money.
  await audit({ actorId: userId, action: "menu.photo_read", entityType: "restaurant", entityId: restaurantId, data: { photos: files.length } });
  const menu = menuFromPhotoReply(await read(photos), restaurant.currency);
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

/** Imports the dishes the restaurant checked (and maybe corrected) in the preview, in the restaurant's currency. */
export async function commitPhotoImport(restaurantId: string, userId: string, input: unknown) {
  const parsed = photoImportDishes.safeParse(input);
  if (!parsed.success) throw new MenuPhotoError(parsed.error.issues[0]?.message || "Check the dishes and try again");
  const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { currency: true } });
  const rows = parsed.data.map((d) => ({ sku: d.sku, category: d.section, item_name: d.name, description: d.description ?? "", price: String(d.price), currency: restaurant.currency }));
  const res = await commitImport(restaurantId, userId, "Menu photos", Papa.unparse(rows), autoMapColumns(Object.keys(rows[0])));
  return { ...res, photos: 0, noPhoto: await dishesWithoutPhoto(restaurantId, rows.map((r) => r.sku)) };
}

/** How many of these dishes still have no photo (after an import), for the "add photos" notice. */
export async function dishesWithoutPhoto(restaurantId: string, skus: string[], comingSoon: string[] = []) {
  const coming = new Set(comingSoon);
  const items = await prisma.menuItem.findMany({ where: { restaurantId, sku: { in: skus }, archived: false, images: { none: {} } }, select: { sku: true } });
  return items.filter((i) => !coming.has(i.sku)).length;
}
