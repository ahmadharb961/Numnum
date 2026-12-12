import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enqueued: { type: string; payload: Record<string, unknown> }[] = [];
vi.mock("@/server/jobs", () => ({ enqueue: async (type: string, payload: Record<string, unknown>) => void enqueued.push({ type, payload }) }));
vi.mock("@/server/media", () => ({
  processImage: async (_buf: Buffer, o: { restaurantId: string; originalName: string }) => {
    const { prisma } = await import("@/server/db");
    return prisma.mediaAsset.create({ data: { restaurantId: o.restaurantId, kind: "IMAGE", storageKey: o.originalName, url: `https://img.test/${o.originalName}`, mimeType: "image/webp", sizeBytes: 1 } });
  },
}));

import { prisma } from "@/server/db";
import { commitOmegaImport, importOmegaPhotos, previewOmegaImport } from "@/server/omega-menu";
import { makeRestaurant, resetDb } from "./helpers";

const LINK = "https://menu.omegasoftware.ca/testgrill";
const PIC = "https://s3.eu-central-1.amazonaws.com/act.omegapos.com/OmegaCloud/1/a.jpg";
let currency = "USD";
let price = 6.5;
let known = true;

function omegaFetch(url: string | URL | Request, init?: RequestInit) {
  const u = String(url);
  if (u === PIC) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
  if (!init?.method) {
    const headers = new Headers([["set-cookie", "XSRF-TOKEN=abc%3D; path=/"], ["set-cookie", "laravel_session=s1; path=/; httponly"]]);
    return new Response("<html></html>", { status: 200, headers });
  }
  const headers = new Headers(init.headers);
  if (headers.get("x-xsrf-token") !== "abc=" || !headers.get("cookie")?.includes("laravel_session=s1")) return new Response("CSRF", { status: 419 });
  const body = JSON.parse(String(init.body));
  if (body.customerid !== "testgrill") return Response.json(0);
  if (u.endsWith("/getRestaurantData")) return Response.json(known ? { brand: { BRAND_NAME: "Test Grill" }, currency: { DESCRIPTION: currency } } : 0);
  return Response.json({
    menu: [
      { DESCRIPTION: "Salads", groups: [{ GROUPNAME: "Salads", items: [{ ID: 1, ITEMNAME: "Tabbouleh", ITEMDESCRIPTION: "Parsley", PRICE: price, PIC }, { ID: 2, ITEMNAME: "Fattoush", PRICE: 5 }] }] },
      { DESCRIPTION: "Burgers", groups: [{ GROUPNAME: "Burgers", items: [{ ID: 3, ITEMNAME: "Cheeseburger", PRICE: 9 }] }] },
    ],
  });
}

describe("importing an Omega QR menu", () => {
  beforeEach(async () => {
    await resetDb();
    enqueued.length = 0;
    currency = "USD";
    price = 6.5;
    known = true;
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => omegaFetch(u, i)));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("previews, imports, and updates on a second import without duplicates", async () => {
    const f = await makeRestaurant();
    const p = await previewOmegaImport(f.restaurant.id, LINK);
    expect(p.restaurantName).toBe("Test Grill");
    expect(p.currencyProblem).toBeNull();
    expect(p.sections.flatMap((s) => s.dishes).length).toBe(3);
    expect(p.existingIds).toEqual([]);

    const r1 = await commitOmegaImport(f.restaurant.id, f.user.id, LINK, ["1", "3"]);
    expect(r1).toMatchObject({ created: 2, updated: 0, photos: 1, noPhoto: 1 });
    expect(enqueued).toEqual([{ type: "import_photos", payload: { restaurantId: f.restaurant.id, userId: f.user.id, photos: [{ sku: "omega-1", url: PIC }] } }]);
    const tab = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: f.restaurant.id, sku: "omega-1" }, include: { menuCategory: true } });
    expect(tab).toMatchObject({ name: "Tabbouleh", description: "Parsley", priceCents: 650, currency: "USD" });
    expect(tab.menuCategory?.name).toBe("Salads");
    expect(await prisma.menuItem.count({ where: { restaurantId: f.restaurant.id, sku: "omega-2" } })).toBe(0);

    price = 7;
    expect((await previewOmegaImport(f.restaurant.id, LINK)).existingIds.sort()).toEqual(["1", "3"]);
    const r2 = await commitOmegaImport(f.restaurant.id, f.user.id, LINK, ["1", "2", "3"]);
    expect(r2).toMatchObject({ created: 1, updated: 2 });
    expect((await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: f.restaurant.id, sku: "omega-1" } })).priceCents).toBe(700);
    // The restaurant's own dishes are never touched.
    expect(await prisma.menuItem.count({ where: { restaurantId: f.restaurant.id } })).toBe(5);
  });

  it("copies photos only onto dishes that have none", async () => {
    const f = await makeRestaurant();
    await commitOmegaImport(f.restaurant.id, f.user.id, LINK, ["1"]);
    const job = enqueued[0].payload as Parameters<typeof importOmegaPhotos>[0];
    expect(await importOmegaPhotos(job)).toBe(1);
    expect(await importOmegaPhotos(job)).toBe(0);
    const imgs = await prisma.menuItemImage.findMany({ where: { menuItem: { sku: "omega-1" } } });
    expect(imgs).toHaveLength(1);
    expect(imgs[0].isMain).toBe(true);
  });

  it("refuses a menu in another currency than the restaurant's", async () => {
    const f = await makeRestaurant();
    currency = "AED";
    expect((await previewOmegaImport(f.restaurant.id, LINK)).currencyProblem).toMatch(/AED/);
    await expect(commitOmegaImport(f.restaurant.id, f.user.id, LINK, ["1"])).rejects.toThrow(/AED/);
    currency = "LBP";
    await expect(commitOmegaImport(f.restaurant.id, f.user.id, LINK, ["1"])).rejects.toThrow(/USD/);
    expect(await prisma.menuItem.count({ where: { restaurantId: f.restaurant.id, sku: { startsWith: "omega-" } } })).toBe(0);
  });

  it("explains links that aren't Omega menus, and unknown restaurants", async () => {
    const f = await makeRestaurant();
    await expect(previewOmegaImport(f.restaurant.id, "https://example.com/menu")).rejects.toThrow(/isn't an Omega menu link/);
    known = false;
    await expect(previewOmegaImport(f.restaurant.id, LINK)).rejects.toThrow(/wasn't found on Omega/);
    await expect(commitOmegaImport(f.restaurant.id, f.user.id, LINK, [])).rejects.toThrow(/at least one dish/);
  });
});
