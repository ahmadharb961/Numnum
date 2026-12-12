import { describe, expect, it } from "vitest";
import { omegaCurrency, omegaImportCsvRows, omegaPhotoUrl, omegaSlug, parseOmegaMenu } from "@/lib/omega-menu";

const PIC = "https://s3.eu-central-1.amazonaws.com/act.omegapos.com/OmegaCloud/1000/SalesItems/img-1.jpg";

const data = { brand: { BRAND_NAME: "Test Grill" }, currency: { DESCRIPTION: "USD", SYNBOL: "$" } };
const menu = {
  menu: [
    {
      DESCRIPTION: "Salads",
      groups: [
        {
          GROUPNAME: "Salads",
          items: [
            { ID: 1, ITEMNAME: "Tabbouleh", AITEMNAME: "تبولة", ITEMDESCRIPTION: "Parsley,<br>bulgur", PRICE: 6.5, PIC },
            { ID: 2, ITEMNAME: "", AITEMNAME: "فتوش", AITEMDESCRIPTION: "خضار", PRICE: "5", PIC: "" },
            { ID: 3, ITEMNAME: "Open price", PRICE: 0 },
            { ID: 4, ITEMNAME: "Halloumi", AITEMNAME: "HALLOUMI", PRICE: 4 },
            { ID: 1, ITEMNAME: "Duplicate", PRICE: 3 },
            { ITEMNAME: "No id", PRICE: 3 },
          ],
        },
      ],
    },
    { DESCRIPTION: "Grills", groups: [{ GROUPNAME: "Chicken", items: [{ ID: 10, ITEMNAME: "Taouk", PRICE: 9, PIC: "https://evil.example.com/a.jpg" }] }, { GROUPNAME: "Beef", items: [{ ID: 11, ITEMNAME: "Kafta", PRICE: 10 }] }] },
    { DESCRIPTION: "Empty", groups: [{ GROUPNAME: "Nothing", items: [] }] },
  ],
};

describe("omegaSlug", () => {
  it("reads the restaurant from Omega links", () => {
    expect(omegaSlug("https://menu.omegasoftware.ca/leilaarabianranches")).toBe("leilaarabianranches");
    expect(omegaSlug("menu.omegasoftware.ca/my-place/?table=4")).toBe("my-place");
    expect(omegaSlug("  HTTPS://MENU.OMEGASOFTWARE.CA/Abc_1  ")).toBe("Abc_1");
  });
  it("refuses other sites and odd paths", () => {
    expect(omegaSlug("https://menu.omegasoftware.ca.evil.com/x")).toBeNull();
    expect(omegaSlug("https://evil.com/menu.omegasoftware.ca/x")).toBeNull();
    expect(omegaSlug("https://menu.omegasoftware.ca/")).toBeNull();
    expect(omegaSlug("https://menu.omegasoftware.ca/a%2F..")).toBeNull();
    expect(omegaSlug("ftp://menu.omegasoftware.ca/x")).toBeNull();
    expect(omegaSlug("not a link")).toBeNull();
  });
});

describe("omegaCurrency", () => {
  it("maps dollars and lira, nothing else", () => {
    expect(omegaCurrency("USD")).toBe("USD");
    expect(omegaCurrency("$")).toBe("USD");
    expect(omegaCurrency("L.L.")).toBe("LBP");
    expect(omegaCurrency("LBP")).toBe("LBP");
    expect(omegaCurrency("ل.ل")).toBe("LBP");
    expect(omegaCurrency("AED")).toBeNull();
    expect(omegaCurrency("")).toBeNull();
  });
});

describe("omegaPhotoUrl", () => {
  it("only accepts Omega's photo storage", () => {
    expect(omegaPhotoUrl(PIC)).toBe(PIC);
    expect(omegaPhotoUrl("https://s3.eu-central-1.amazonaws.com/other-bucket/a.jpg")).toBeNull();
    expect(omegaPhotoUrl("http://s3.eu-central-1.amazonaws.com/act.omegapos.com/a.jpg")).toBeNull();
    expect(omegaPhotoUrl("https://s3.eu-central-1.amazonaws.com/act.omegapos.com/a.svg")).toBeNull();
    expect(omegaPhotoUrl("https://s3.eu-central-1.amazonaws.com/act.omegapos.com/folder/")).toBeNull();
    expect(omegaPhotoUrl(null)).toBeNull();
  });
});

describe("parseOmegaMenu", () => {
  const m = parseOmegaMenu("test", data, menu);
  it("reads the restaurant and currency", () => {
    expect(m.restaurantName).toBe("Test Grill");
    expect(parseOmegaMenu("t", { ...data, branch: { OTHERNAME: "Test Grill Hamra" } }, menu).restaurantName).toBe("Test Grill Hamra");
    expect(m.currency).toBe("USD");
  });
  it("keeps priced, named, unique dishes and falls back to Arabic", () => {
    expect(m.sections.map((s) => s.name)).toEqual(["Salads", "Grills · Chicken", "Grills · Beef"]);
    const salads = m.sections[0].dishes;
    expect(salads.map((d) => d.sku)).toEqual(["omega-1", "omega-2", "omega-4"]);
    expect(salads[2].nameAr).toBeNull();
    expect(salads[0]).toMatchObject({ name: "Tabbouleh", nameAr: "تبولة", description: "Parsley, bulgur", price: 6.5, photoUrl: PIC });
    expect(salads[1]).toMatchObject({ name: "فتوش", description: "خضار", price: 5, photoUrl: null });
  });
  it("drops photos from anywhere but Omega", () => {
    expect(m.sections[1].dishes[0].photoUrl).toBeNull();
  });
  it("refuses an answer without a menu", () => {
    expect(() => parseOmegaMenu("x", data, 0)).toThrow();
  });
  it("leaves the currency empty when numnum doesn't support it", () => {
    const aed = parseOmegaMenu("x", { currency: { DESCRIPTION: "AED" } }, menu);
    expect(aed.currency).toBeNull();
    expect(aed.currencyLabel).toBe("AED");
    expect(aed.restaurantName).toBe("x");
  });
  it("builds import rows only for the chosen dishes", () => {
    const rows = omegaImportCsvRows(m, new Set(["1", "11"]));
    expect(rows).toEqual([
      { sku: "omega-1", category: "Salads", item_name: "Tabbouleh", description: "Parsley, bulgur", price: "6.5", currency: "USD" },
      { sku: "omega-11", category: "Grills · Beef", item_name: "Kafta", description: "", price: "10", currency: "USD" },
    ]);
  });
});
