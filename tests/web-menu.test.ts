import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueued: { type: string; payload: Record<string, unknown> }[] = [];
vi.mock("@/server/jobs", () => ({ enqueue: async (type: string, payload: Record<string, unknown>) => void enqueued.push({ type, payload }) }));

import { htmlToText, parseJsonLd, parseShopify, parseWooCommerce, splitIngredients } from "@/lib/web-menu";
import { prisma } from "@/server/db";
import { commitWebImport, fetchWebMenu, NoWebMenu, previewWebImport } from "@/server/web-menu";
import { SafeFetchError, type FetchedPage } from "@/server/safe-fetch";
import { makeRestaurant, resetDb } from "./helpers";

const SHOP_PRODUCTS = {
  products: [
    { id: 101, title: "Double Smash", product_type: "Burgers", body_html: "<p>Two smashed patties.</p><p>Ingredients: beef, cheddar, pickles</p>", variants: [{ price: "9.50" }, { price: "7.50" }], images: [{ src: "https://cdn.shopify.com/s/files/smash.jpg" }] },
    { id: 102, title: "Fries", product_type: "", body_html: "", variants: [{ price: "3.00" }], images: [] },
    { id: 103, title: "Gift card", product_type: "Gift", body_html: "", variants: [{ price: "0" }], images: [] },
  ],
};

describe("website menu parsers", () => {
  it("turns HTML descriptions into text", () => {
    expect(htmlToText("<p>Fresh &amp; hot</p><ul><li>One</li><li>Two</li></ul>")).toBe("Fresh & hot\n• One\n• Two");
  });
  it("splits an Ingredients line out of the description", () => {
    expect(splitIngredients("Two patties\nIngredients: beef, cheese")).toEqual({ description: "Two patties", ingredients: "beef, cheese" });
    expect(splitIngredients("المكونات: لحم، جبنة").ingredients).toBe("لحم، جبنة");
    expect(splitIngredients("Just a dish")).toEqual({ description: "Just a dish", ingredients: null });
  });
  it("reads Shopify products: cheapest variant, type as section, photo, ingredients", () => {
    const m = parseShopify([SHOP_PRODUCTS], "shop.test", "Smash Shop", "USD");
    expect(m.currency).toBe("USD");
    expect(m.sections.map((s) => s.name)).toEqual(["Burgers", "Menu"]);
    const d = m.sections[0].dishes[0];
    expect(d).toMatchObject({ sku: "shop-101", name: "Double Smash", price: 7.5, description: "Two smashed patties.", ingredients: "beef, cheddar, pickles", photoUrl: "https://cdn.shopify.com/s/files/smash.jpg" });
    expect(m.sections.flatMap((s) => s.dishes).some((x) => x.name === "Gift card")).toBe(false); // no price
  });
  it("reads WooCommerce Store API products in minor units", () => {
    const m = parseWooCommerce([[{ id: 7, name: "Manousheh &amp; Zaatar", short_description: "<p>Thyme</p>", prices: { price: "250", currency_code: "USD", currency_minor_unit: 2 }, images: [{ src: "https://site.test/wp-content/z.jpg" }], categories: [{ name: "Bakery" }] }]], "site.test", "Bakery");
    expect(m.currency).toBe("USD");
    expect(m.sections[0]).toMatchObject({ name: "Bakery", dishes: [{ sku: "woo-7", name: "Manousheh & Zaatar", price: 2.5, description: "Thyme" }] });
  });
  it("reads a schema.org menu from the page", () => {
    const ld = { "@context": "https://schema.org", "@type": "Restaurant", name: "Beit Test", hasMenu: { "@type": "Menu", hasMenuSection: [{ "@type": "MenuSection", name: "Mezze", hasMenuItem: [{ "@type": "MenuItem", name: "Hummus", description: "Chickpeas", offers: { "@type": "Offer", price: "4", priceCurrency: "USD" }, image: "https://site.test/h.jpg" }] }] } };
    const m = parseJsonLd(`<html><script type="application/ld+json">${JSON.stringify(ld)}</script><script type="application/ld+json">{broken</script></html>`, "site.test");
    expect(m).toMatchObject({ restaurantName: "Beit Test", currency: "USD", sections: [{ name: "Mezze", dishes: [{ name: "Hummus", price: 4, photoUrl: "https://site.test/h.jpg" }] }] });
    expect(parseJsonLd("<html><p>no data</p></html>", "x")).toBeNull();
  });
  it("only keeps https photo links", () => {
    const m = parseShopify([{ products: [{ id: 1, title: "A", variants: [{ price: "1" }], images: [{ src: "http://insecure/a.jpg" }] }] }], "h", "n", null);
    expect(m.sections[0].dishes[0].photoUrl).toBeNull();
  });
});

describe("website menu import", () => {
  let price = "7.50";
  const page = (url: string, body: string, contentType = "text/html"): FetchedPage => ({ url, contentType, body: Buffer.from(body) });
  const fakeShop = async (url: string): Promise<FetchedPage> => {
    if (url === "https://smash.test/") return page(url, '<html><title>Smash Shop</title><link href="/cdn/shop/t/1/x.css"></html>');
    if (url.startsWith("https://smash.test/products.json")) return page(url, JSON.stringify(url.includes("page=1") ? { products: [{ ...SHOP_PRODUCTS.products[0], variants: [{ price }] }, SHOP_PRODUCTS.products[1]] } : { products: [] }), "application/json");
    if (url === "https://smash.test/cart.js") return page(url, JSON.stringify({ currency: "USD" }), "application/json");
    throw new Error(`unexpected ${url}`);
  };

  beforeEach(async () => {
    await resetDb();
    enqueued.length = 0;
    price = "7.50";
  });

  it("previews, imports with ingredients and photos, then updates on a second import", async () => {
    const { restaurant, user: owner } = await makeRestaurant();
    const preview = await previewWebImport(restaurant.id, "smash.test", fakeShop);
    expect(preview).toMatchObject({ source: "shopify", restaurantName: "Smash Shop", currency: "USD", currencyProblem: null, existingIds: [] });
    const ids = preview.sections.flatMap((s) => s.dishes.map((d) => d.id));

    const first = await commitWebImport(restaurant.id, owner.id, "smash.test", ids, fakeShop);
    expect(first).toMatchObject({ created: 2, updated: 0, photos: 1 });
    expect(enqueued[0]).toMatchObject({ type: "import_photos", payload: { source: "web", photos: [{ sku: "shop-101", url: "https://cdn.shopify.com/s/files/smash.jpg" }] } });
    const smash = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: restaurant.id, sku: "shop-101" } });
    expect(smash).toMatchObject({ name: "Double Smash", priceCents: 750, ingredients: "beef, cheddar, pickles", description: "Two smashed patties." });

    price = "8.00";
    expect((await previewWebImport(restaurant.id, "smash.test", fakeShop)).existingIds.sort()).toEqual(ids.sort());
    const second = await commitWebImport(restaurant.id, owner.id, "https://smash.test/", ["shop-101"], fakeShop);
    expect(second).toMatchObject({ created: 0, updated: 1 });
    expect((await prisma.menuItem.findFirstOrThrow({ where: { sku: "shop-101" } })).priceCents).toBe(800);
    expect(await prisma.menuItem.count({ where: { restaurantId: restaurant.id, sku: { startsWith: "shop-" } } })).toBe(2);
  });

  it("says when a site has no menu it can read exactly", async () => {
    const plain = async (url: string) => page(url, "<html><title>Just a page</title><p>Welcome</p></html>");
    await expect(fetchWebMenu("https://plain.test/", plain)).rejects.toBeInstanceOf(NoWebMenu);
  });

  it("says so when a Shopify store refuses its product list", async () => {
    const blocking = async (url: string) => {
      if (url.includes("products.json")) throw new SafeFetchError("refused", 429);
      return fakeShop(url);
    };
    await expect(fetchWebMenu("smash.test", blocking)).rejects.toThrow(/answered 429/);
  });

  it("falls back to the Atom feed when /products.json is refused", async () => {
    const atom = `<?xml version="1.0"?><feed xmlns:s="http://jadedpixel.com/-/spec/shopify"><title>Smash Shop</title>
      <entry><id>https://smash.test/products/101</id><title>Double Smash</title><s:type>Burgers</s:type>
        <summary type="html"><![CDATA[<table><tr><td><img width="200" src="https://cdn.shopify.com/s/files/smash.jpg"></td><td><strong>Price: </strong>7.50</td></tr>
        <tr><td colspan="2"><p>Two smashed patties.</p><p>Ingredients: beef, cheddar</p></td></tr></table>]]></summary>
        <s:variant><id>https://smash.test/products/101</id><title>Small</title><s:price currency="USD">7.50</s:price></s:variant>
        <s:variant><id>https://smash.test/products/101</id><title>Large</title><s:price currency="USD">9.50</s:price></s:variant></entry>
      <entry><id>https://smash.test/products/102</id><title>Fries &amp; Dip</title><s:type>Sides</s:type>
        <summary type="html">&lt;p&gt;Crispy.&lt;/p&gt;</summary><s:variant><s:price currency="USD">3.00</s:price></s:variant></entry></feed>`;
    const blocking = async (url: string) => {
      if (url.includes("products.json")) throw new SafeFetchError("refused", 429);
      if (url === "https://smash.test/collections/all.atom") return page(url, atom, "application/atom+xml");
      return fakeShop(url);
    };
    const menu = await fetchWebMenu("smash.test", blocking);
    expect(menu).toMatchObject({ source: "shopify", currency: "USD" });
    expect(menu.sections.map((s) => s.name)).toEqual(["Burgers", "Sides"]);
    expect(menu.sections[0].dishes[0]).toMatchObject({ sku: "shop-101", name: "Double Smash", price: 7.5, description: "Two smashed patties.", ingredients: "beef, cheddar", photoUrl: "https://cdn.shopify.com/s/files/smash.jpg" });
    expect(menu.sections[1].dishes[0]).toMatchObject({ sku: "shop-102", name: "Fries & Dip", price: 3, description: "Crispy." });
  });

  it("reads every product through the sitemap when /products.json is refused", async () => {
    const js = (id: number, title: string, type: string, cents: number) => JSON.stringify({ id, title, type, description: "<p>Tasty.</p>", variants: [{ price: cents }], featured_image: "//cdn.shopify.com/s/files/x.jpg" });
    const blocking = async (url: string) => {
      if (url.includes("products.json")) throw new SafeFetchError("refused", 429);
      if (url === "https://smash.test/sitemap.xml") return page(url, "<sitemapindex><sitemap><loc>https://smash.test/sitemap_products_1.xml?from=1&amp;to=9</loc></sitemap></sitemapindex>", "application/xml");
      if (url === "https://smash.test/sitemap_products_1.xml?from=1&to=9") return page(url, "<urlset><url><loc>https://smash.test/</loc></url><url><loc>https://smash.test/products/smash</loc></url><url><loc>https://smash.test/products/fries</loc></url></urlset>", "application/xml");
      if (url === "https://smash.test/products/smash.js") return page(url, js(101, "Double Smash", "Burgers", 750), "text/javascript");
      if (url === "https://smash.test/products/fries.js") return page(url, js(102, "Fries", "Sides", 300), "text/javascript");
      return fakeShop(url);
    };
    const menu = await fetchWebMenu("smash.test", blocking);
    expect(menu.currency).toBe("USD");
    expect(menu.sections.flatMap((s) => s.dishes.map((d) => [d.sku, d.price, d.photoUrl]))).toEqual([
      ["shop-101", 7.5, "https://cdn.shopify.com/s/files/x.jpg"],
      ["shop-102", 3, "https://cdn.shopify.com/s/files/x.jpg"],
    ]);
  });

  it("refuses a menu in another currency", async () => {
    const { restaurant, user: owner } = await makeRestaurant();
    const aed = async (url: string) => (url.endsWith("cart.js") ? page(url, JSON.stringify({ currency: "AED" }), "application/json") : fakeShop(url));
    expect((await previewWebImport(restaurant.id, "smash.test", aed)).currencyProblem).toMatch(/AED/);
    await expect(commitWebImport(restaurant.id, owner.id, "smash.test", ["shop-101"], aed)).rejects.toThrow(/AED/);
  });
});
