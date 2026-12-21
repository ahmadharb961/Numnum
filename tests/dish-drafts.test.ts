import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { makeRestaurant, resetDb } from "./helpers";
import { priceCart } from "@/server/orders";
import { onboardingChecklist } from "@/server/restaurants";

// A guest visitor (normally read from the session cookie).
vi.mock("@/server/auth", async (orig) => ({ ...(await orig<object>()), getCurrentUser: async () => null }));
const { getPublicItem } = await import("@/server/items");

beforeEach(resetDb);

describe("a dish without a photo is a draft", () => {
  it("customers can't open or order it until it has a photo", async () => {
    const f = await makeRestaurant();
    await prisma.menuItemImage.deleteMany({ where: { menuItemId: f.fries.id } });

    expect(await getPublicItem(f.fries.id)).toBeNull();
    expect(await getPublicItem(f.burger.id)).not.toBeNull();
    const priced = await priceCart(f.restaurant.id, [{ menuItemId: f.fries.id, quantity: 1, selections: {} }]);
    expect(priced.fieldErrors["items.0"]).toBe("This item is no longer on the menu");
  });

  it("the menu step counts once a dish has a photo; every dish needs one for the photos step", async () => {
    const f = await makeRestaurant();
    const step = async (key: string) => (await onboardingChecklist(f.restaurant.id)).find((c) => c.key === key)?.done;
    expect(await step("menu")).toBe(true);
    expect(await step("photos")).toBe(true);
    await prisma.menuItemImage.deleteMany({ where: { menuItemId: f.fries.id } });
    expect(await step("menu")).toBe(true);
    expect(await step("photos")).toBe(false);
    await prisma.menuItemImage.deleteMany({ where: { menuItemId: f.burger.id } });
    expect(await step("menu")).toBe(false);
  });
});
