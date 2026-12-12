import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { menuFromPhotoReply, photoSku, type MenuPhotoReply } from "@/lib/menu-photo";
import { commitPhotoImport, readMenuPhotos } from "@/server/menu-photo";
import { makeRestaurant, resetDb } from "./helpers";

const reply = (over: Partial<MenuPhotoReply> = {}): MenuPhotoReply => ({
  restaurant_name: "Test Grill",
  currency: "USD",
  currency_label: "$",
  sections: [
    {
      name: "Salads",
      dishes: [
        { name: "Tabbouleh", name_ar: "تبولة", description: "Parsley, bulgur", price: 6.5 },
        { name: "Fattoush", name_ar: null, description: null, price: 5 },
        { name: "Unreadable", name_ar: null, description: null, price: 0 },
      ],
    },
    { name: "Grills", dishes: [{ name: "Shish Taouk", name_ar: null, description: "Sizes: S 8, L 12", price: 12 }] },
    { name: "Salads", dishes: [{ name: "Tabbouleh", name_ar: null, description: null, price: 7 }] },
  ],
  ...over,
});

describe("reading a menu from photos (pure)", () => {
  it("makes stable, unique SKUs from dish names", () => {
    const taken = new Set<string>();
    expect(photoSku("Shish Taouk", taken)).toBe("menu-shish-taouk");
    expect(photoSku("shish  taouk!", taken)).toBe("menu-shish-taouk-2");
    expect(photoSku("Crème brûlée", taken)).toBe("menu-creme-brulee");
    expect(photoSku("فتوش", taken)).toBe("menu-فتوش");
    expect(photoSku("!!!", taken)).toBe("menu-dish");
  });

  it("keeps priced dishes and merges a section that continues on another page", () => {
    const m = menuFromPhotoReply(reply(), "USD");
    expect(m.sections.map((s) => [s.name, s.dishes.map((d) => d.sku)])).toEqual([
      ["Salads", ["menu-tabbouleh", "menu-fattoush", "menu-tabbouleh-2"]],
      ["Grills", ["menu-shish-taouk"]],
    ]);
    expect(m.currency).toBe("USD");
    expect(m.currencyGuessed).toBe(false);
  });

  it("assumes the restaurant's currency only when the menu prints none", () => {
    expect(menuFromPhotoReply(reply({ currency: "unknown", currency_label: "" }), "LBP")).toMatchObject({ currency: "LBP", currencyGuessed: true });
    expect(menuFromPhotoReply(reply({ currency: "other", currency_label: "EUR" }), "USD")).toMatchObject({ currency: null, currencyLabel: "EUR" });
  });
});

describe("importing a menu from photos", () => {
  let photo: Buffer;
  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    photo = await sharp({ create: { width: 40, height: 60, channels: 3, background: "#fff" } }).png().toBuffer();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads photos into a preview, then imports the checked dishes with the no-photo count", async () => {
    const f = await makeRestaurant();
    const read = vi.fn(async (photos: string[]) => {
      expect(photos).toHaveLength(2);
      expect(Buffer.from(photos[0], "base64").subarray(0, 2).toString("hex")).toBe("ffd8"); // sent as JPEG
      return reply();
    });
    const p = await readMenuPhotos(f.restaurant.id, f.user.id, [photo, photo], read);
    expect(p.currencyProblem).toBeNull();
    expect(p.sections.flatMap((s) => s.dishes)).toHaveLength(4);

    const r = await commitPhotoImport(f.restaurant.id, f.user.id, [
      { sku: "menu-tabbouleh", section: "Salads", name: "Tabbouleh", description: "Parsley, bulgur", price: 6.75 },
      { sku: "menu-shish-taouk", section: "Grills", name: "Shish Tawouk", description: null, price: 12 },
    ]);
    expect(r).toMatchObject({ created: 2, updated: 0, noPhoto: 2 });
    const tab = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: f.restaurant.id, sku: "menu-tabbouleh" } });
    expect(tab).toMatchObject({ priceCents: 675, currency: "USD" });
    expect((await readMenuPhotos(f.restaurant.id, f.user.id, [photo], async () => reply())).existingIds.sort()).toEqual(["menu-shish-taouk", "menu-tabbouleh"]);
  });

  it("only imports numnum's own photo SKUs, never the restaurant's other dishes", async () => {
    const f = await makeRestaurant();
    await expect(commitPhotoImport(f.restaurant.id, f.user.id, [{ sku: "BRG001", section: "X", name: "Hacked", description: null, price: 1 }])).rejects.toThrow();
    await expect(commitPhotoImport(f.restaurant.id, f.user.id, [])).rejects.toThrow(/at least one dish/);
    expect((await prisma.menuItem.findFirstOrThrow({ where: { sku: "BRG001" } })).name).toBe("Double Smash Burger");
  });

  it("flags a menu in another currency and refuses non-images", async () => {
    const f = await makeRestaurant();
    expect((await readMenuPhotos(f.restaurant.id, f.user.id, [photo], async () => reply({ currency: "LBP", currency_label: "L.L." }))).currencyProblem).toMatch(/LBP/);
    await expect(readMenuPhotos(f.restaurant.id, f.user.id, [Buffer.from("not an image")], async () => reply())).rejects.toThrow(/couldn't be opened/);
  });

  it("caps AI reads per restaurant per day, and is off without an API key", async () => {
    const f = await makeRestaurant();
    const read = vi.fn(async () => reply());
    for (let i = 0; i < 10; i++) await readMenuPhotos(f.restaurant.id, f.user.id, [photo], read);
    await expect(readMenuPhotos(f.restaurant.id, f.user.id, [photo], read)).rejects.toThrow(/many times today/);
    expect(read).toHaveBeenCalledTimes(10);
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const g = await makeRestaurant();
    await expect(readMenuPhotos(g.restaurant.id, g.user.id, [photo], read)).rejects.toThrow(/isn't available yet/);
  });
});
