import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createOrder } from "@/server/orders";
import { basePrice, cleanWeights, weightGroup, weightLabel, weightPrice } from "@/lib/weight";
import { givePhotos, makeCustomer, makeRestaurant, resetDb } from "./helpers";

describe("sold by weight", () => {
  it("labels and prices each weight from the price per kg", () => {
    expect([250, 500, 1000, 1500, 2000].map((g) => weightLabel(g))).toEqual(["250 g", "½ kg", "1 kg", "1½ kg", "2 kg"]);
    expect(weightLabel(500, { kg: "كغ", g: "غ" })).toBe("½ كغ");
    expect(weightPrice(2000, 500)).toBe(1000);
    expect(weightPrice(2000, 250)).toBe(500);
    expect(weightPrice(1_500_000, 750)).toBe(1_125_000);
    expect(cleanWeights(["1000", "250", "250", "7", "x"])).toEqual([250, 1000]);
  });

  it("a dish sold by weight costs only the weight picked", () => {
    const d = { soldByWeight: true, weightGrams: [500, 1000], priceCents: 2000 };
    expect(basePrice(d)).toBe(0);
    const g = weightGroup(d)!;
    expect(g.required).toBe(true);
    expect(g.options.map((o) => [o.name, o.priceDeltaCents, o.isDefault])).toEqual([["½ kg", 1000, true], ["1 kg", 2000, false]]);
    expect(weightGroup({ ...d, soldByWeight: false })).toBeNull();
    expect(basePrice({ ...d, weightGrams: [] })).toBe(2000);
  });

  describe("orders", () => {
    let userId: string;
    beforeEach(async () => {
      await resetDb();
      userId = (await makeCustomer()).id;
    });
    const meta = () => ({ deviceKey: "device-kg-aaaaaaaaaaaaa", ipHash: null, userId });
    const key = (s: string) => `test-kg-${s}-${"x".repeat(16)}`;

    it("charges the weight's price, requires a weight and refuses a weight not offered", async () => {
      const f = await makeRestaurant();
      await givePhotos(f.restaurant.id);
      await prisma.menuItem.update({ where: { id: f.fries.id }, data: { soldByWeight: true, weightGrams: [500, 1000], priceCents: 2000 } });
      const base = { restaurantId: f.restaurant.id, fulfillment: "DELIVERY", customer: { name: "John Smith", phone: "70 123 456", address: "Beirut, Hamra, Main street", latitude: 33.8995, longitude: 35.4807 } };
      const o = await createOrder({ ...base, idempotencyKey: key("a"), items: [{ menuItemId: f.fries.id, quantity: 2, selections: { weight: ["1000"] } }] }, meta());
      const saved = await prisma.order.findUniqueOrThrow({ where: { reference: o.reference }, include: { items: { include: { customizations: true } } } });
      expect(saved.subtotalCents).toBe(4000);
      expect(saved.items[0].customizations.map((c) => [c.groupName, c.optionName])).toEqual([["Weight", "1 kg"]]);
      await expect(createOrder({ ...base, idempotencyKey: key("b"), items: [{ menuItemId: f.fries.id, quantity: 1, selections: {} }] }, meta())).rejects.toBeTruthy();
      await expect(createOrder({ ...base, idempotencyKey: key("c"), items: [{ menuItemId: f.fries.id, quantity: 1, selections: { weight: ["250"] } }] }, meta())).rejects.toBeTruthy();
    });
  });
});
