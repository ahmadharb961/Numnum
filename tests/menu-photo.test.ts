import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { looksLikeMenuText, menuFromPhotoReply, menuPdfLink, pageText, photoSku, type MenuPhotoReply } from "@/lib/menu-photo";
import { commitPhotoImport, menuModel, readMenuLink, readMenuPdf, readMenuPhotos, type MenuPart } from "@/server/menu-photo";
import { isPublicAddress } from "@/server/safe-fetch";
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
    const read = vi.fn(async (parts: MenuPart[]) => {
      expect(parts).toHaveLength(2);
      expect(parts[0].kind).toBe("image");
      expect(Buffer.from(parts[0].data, "base64").subarray(0, 2).toString("hex")).toBe("ffd8"); // sent as JPEG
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

describe("menu web pages (pure)", () => {
  const html = `<html><head><style>.a{}</style><script>var x=1</script></head><body><h1>Menu</h1><ul><li>Hummus &amp; bread 4.5$</li><li>Fattoush 5$</li><li>Taouk 8$</li><li>Kafta 9$</li><li>Lemonade 3$</li></ul><p>Call&nbsp;us &#8211; open daily</p><a href="/files/Our-Menu.pdf?v=2">Download menu</a></body></html>`;
  it("keeps the text, drops scripts and styles, decodes entities", () => {
    const t = pageText(html);
    expect(t).toContain("Hummus & bread 4.5$");
    expect(t).toContain("Call us – open daily");
    expect(t).not.toMatch(/var x|\.a\{/);
    expect(looksLikeMenuText(t + " ".repeat(10) + "Fresh Lebanese food made daily in Beirut since 1990, delivered to your door.")).toBe(true);
    expect(looksLikeMenuText("Loading…")).toBe(false);
  });
  it("finds the menu PDF linked from a page", () => {
    expect(menuPdfLink(html, "https://resto.example/menu")).toBe("https://resto.example/files/Our-Menu.pdf?v=2");
    expect(menuPdfLink(`<a href="a.pdf">Prices</a><a href="b.pdf">Terms</a>`, "https://x.example/")).toBeNull();
  });
  it("only allows public internet addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.5.4", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "100.64.0.1"]) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "104.16.1.1", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(isPublicAddress(ip), ip).toBe(true);
    expect(isPublicAddress("localhost")).toBe(false);
  });
});

describe("importing a menu from a PDF or a link", () => {
  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
  });
  afterEach(() => vi.unstubAllEnvs());
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
  const page = (contentType: string, body: string | Buffer) => async (url: string) => ({ url, contentType, body: Buffer.isBuffer(body) ? body : Buffer.from(body) });

  it("sends a PDF as a document, and refuses files that aren't PDFs", async () => {
    const f = await makeRestaurant();
    const read = vi.fn(async (parts: MenuPart[]) => (expect(parts.map((p) => p.kind)).toEqual(["pdf"]), reply()));
    expect((await readMenuPdf(f.restaurant.id, f.user.id, pdf, read)).sections).toHaveLength(2);
    await expect(readMenuPdf(f.restaurant.id, f.user.id, Buffer.from("hello"), read)).rejects.toThrow(/isn't a PDF/);
  });

  it("reads a menu web page as text, or follows its PDF link, or explains when it can't", async () => {
    const f = await makeRestaurant();
    const menuPage = `<ul>${["Hummus with pine nuts 4.5$", "Fattoush with pomegranate 5$", "Shish Taouk plate 8$", "Kafta skewers 9$", "Fresh lemonade with mint 3$"].map((d) => `<li>${d}</li>`).join("")}</ul><p>Fresh Lebanese food made daily in Beirut, delivered to your door every day of the week.</p>`;
    let got: MenuPart[] = [];
    const read = async (parts: MenuPart[]) => ((got = parts), reply());
    await readMenuLink(f.restaurant.id, f.user.id, "resto.example/menu", read, page("text/html; charset=utf-8", menuPage));
    expect(got[0]).toMatchObject({ kind: "text", url: "https://resto.example/menu" });
    expect(got[0].data).toContain("Kafta skewers 9$");

    const opened: string[] = [];
    const fetchPage = async (url: string) => (opened.push(url), url.endsWith(".pdf") ? { url, contentType: "application/pdf", body: pdf } : { url, contentType: "text/html", body: Buffer.from(`<div id="app"></div><a href="/menu.pdf">Our menu</a>`) });
    await readMenuLink(f.restaurant.id, f.user.id, "https://resto.example", read, fetchPage);
    expect(opened).toEqual(["https://resto.example", "https://resto.example/menu.pdf"]);
    expect(got[0].kind).toBe("pdf");

    await expect(readMenuLink(f.restaurant.id, f.user.id, "https://spa.example", read, page("text/html", `<div id="root"></div>`))).rejects.toThrow(/couldn't be read/);
  });

  it("refuses links to numnum's own network", async () => {
    const f = await makeRestaurant();
    const read = vi.fn(async () => reply());
    for (const link of ["http://localhost/admin", "http://127.0.0.1/admin", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://10.0.0.5:8080/x", "file:///etc/passwd"]) {
      await expect(readMenuLink(f.restaurant.id, f.user.id, link, read), link).rejects.toThrow();
    }
    expect(read).not.toHaveBeenCalled();
  });
});

describe("menu AI model setting", () => {
  it("uses Haiku unless the setting says opus", () => {
    expect(menuModel(undefined)).toBe("claude-haiku-5-5");
    expect(menuModel("")).toBe("claude-haiku-5-5");
    expect(menuModel("haiku")).toBe("claude-haiku-5-5");
    expect(menuModel(" Opus ")).toBe("claude-opus-5-5");
    expect(menuModel("sonnet")).toBe("claude-haiku-5-5");
  });
});
