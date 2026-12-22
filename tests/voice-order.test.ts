import { describe, expect, it } from "vitest";
import { buildVoiceLines, optionLines, orderProblems, readUnderstood, type VoiceMenuItem } from "@/lib/voice-order";
import { askModel } from "@/server/voice-order";

const opt = (id: string, name: string, priceDeltaCents = 0, available = true) => ({ id, name, priceDeltaCents, available });
const menu: VoiceMenuItem[] = [
  {
    id: "zaatar",
    name: "Zaatar Manousheh",
    description: "Thyme and olive oil",
    priceCents: 150,
    groups: [
      { id: "size", name: "Size", type: "SINGLE", required: true, minSelect: 1, maxSelect: 1, options: [opt("s-small", "Small"), opt("s-large", "Large", 50)] },
      { id: "add", name: "Add-ons", type: "MULTIPLE", required: false, minSelect: 0, maxSelect: 2, options: [opt("a-veg", "Vegetables (khodra)", 25), opt("a-cheese", "Cheese", 75), opt("a-gone", "Labneh", 50, false)] },
    ],
  },
  { id: "pepsi", name: "Pepsi", description: null, priceCents: 100, groups: [] },
];

describe("voice order lines", () => {
  it("shows each dish's choices with short ids that read back to the same options", () => {
    const lines = optionLines("d1", menu[0].groups, "USD");
    expect(lines.join("\n")).toContain("d1g2o1=Vegetables (khodra) (+$0.25)");
    expect(lines.join("\n")).not.toContain("Labneh"); // unavailable options aren't offered
    // An unavailable option before an available one keeps its position, so ids match buildVoiceLines.
    const dish: VoiceMenuItem = { id: "x", name: "X", description: null, priceCents: 100, groups: [{ id: "g", name: "Sauce", type: "SINGLE", required: false, minSelect: 0, maxSelect: 1, options: [opt("gone", "Gone", 0, false), opt("bbq", "BBQ")] }] };
    expect(optionLines("d1", dish.groups, "USD")[0]).toContain("d1g1o2=BBQ");
    expect(buildVoiceLines({ lines: [{ dish: "d1", quantity: 1, options: ["d1g1o2"], note: null }] }, [dish]).lines[0].selections).toEqual({ g: ["bbq"] });
  });

  it("builds priced cart lines and picks a required size the customer didn't say", () => {
    const r = buildVoiceLines({ lines: [{ dish: "d1", quantity: 2, options: ["d1g2o1"], note: null }, { dish: "d2", quantity: 1, options: [], note: null }], missing: ["Diet Pepsi"] }, menu);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatchObject({ menuItemId: "zaatar", quantity: 2, unitBaseCents: 150, unitOptionsCents: 25, selections: { size: ["s-small"], add: ["a-veg"] } });
    expect(r.lines[0].summary).toEqual(["Small", "Vegetables (khodra)"]);
    expect(r.picked).toEqual(["Zaatar Manousheh: Size Small"]);
    expect(r.missing).toEqual(["Diet Pepsi"]);
  });

  it("ignores made-up dishes and options, unavailable options and silly quantities", () => {
    const r = buildVoiceLines({ lines: [{ dish: "d9", quantity: 1, options: [] }, { dish: "d1", quantity: 500, options: ["d1g1o2", "d1g2o3", "x"], note: " well done " }] }, menu);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ quantity: 50, selections: { size: ["s-large"] }, unitOptionsCents: 50, note: "well done" });
    expect(r.picked).toEqual([]);
    // A capped quantity is said out loud, never silently changed.
    expect(r.missing).toEqual(["Zaatar Manousheh: up to 50 per order (call the restaurant for more)"]);
  });
});

describe("Ask numnum model setting", () => {
  it("uses Haiku unless the hosting settings ask for Sonnet", () => {
    expect(askModel(undefined)).toBe("claude-haiku-5-5");
    expect(askModel("haiku")).toBe("claude-haiku-5-5");
    expect(askModel(" Sonnet ")).toBe("claude-sonnet-5-5");
  });
});

describe("Ask numnum search step", () => {
  it("keeps clean, short, unique search words and restaurant names", () => {
    const u = readUnderstood({ terms: ["Warak Enab", "ورق عنب", "warak enab", "x", 5, "a".repeat(60)], restaurants: [" Burger House "], browse: "yes" });
    expect(u).toEqual({ terms: ["warak enab", "ورق عنب"], restaurants: ["burger house"], browse: false });
    expect(readUnderstood(null)).toEqual({ terms: [], restaurants: [], browse: false });
  });
  it("checks one main per person and the budget with delivery", () => {
    const m: VoiceMenuItem[] = [
      { id: "b", name: "Classic Burger", description: null, priceCents: 600, section: "Burgers", groups: [] },
      { id: "l", name: "Fresh Lemonade", description: null, priceCents: 300, section: "Drinks", groups: [] },
    ];
    const line = (id: string, q: number, c: number) => ({ menuItemId: id, name: id === "b" ? "Classic Burger" : "Fresh Lemonade", quantity: q, unitBaseCents: c, unitOptionsCents: 0 });
    expect(orderProblems([line("b", 6, 600), line("l", 2, 300)], m, 8, 0, 0, "USD")[0]).toContain("6 main dishes but needs 8");
    expect(orderProblems([line("b", 8, 600)], m, 8, 0, 0, "USD")).toEqual([]);
    expect(orderProblems([line("b", 6, 600)], m, 0, 3500, 150, "USD")[0]).toContain("$37.50");
    expect(orderProblems([line("b", 5, 600)], m, 0, 3500, 150, "USD")).toEqual([]);
  });
});
