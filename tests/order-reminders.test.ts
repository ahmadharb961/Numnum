import { beforeEach, describe, expect, it, vi } from "vitest";

const orders: { id: string; reference: string; restaurantId: string; createdAt: Date; totalCents: number; currency: string }[] = [];
const pushes: { restaurantId: string; title: string; body: string; tag?: string }[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db", () => ({ prisma: { order: { findMany: vi.fn(async () => orders) } } }));
vi.mock("@/server/push", () => ({
  pushToRestaurantStaff: vi.fn(async (restaurantId: string, msg: (t: (k: string, v?: Record<string, unknown>) => string) => { title: string; body: string; tag?: string }) => {
    const t = (k: string, v: Record<string, unknown> = {}) => k.replace(/\{(\w+)\}/g, (_, x) => String(v[x]));
    pushes.push({ restaurantId, ...msg(t) });
  }),
}));

describe("new-order reminders", () => {
  beforeEach(() => {
    orders.length = 0;
    pushes.length = 0;
  });

  it("rings every 6 seconds while an order waits, one notification replacing the last", async () => {
    const { remindUnacceptedOrders } = await import("@/server/order-reminders");
    const placed = new Date("2026-12-22T12:00:00Z");
    orders.push({ id: "o1", reference: "NN-1", restaurantId: "r1", createdAt: placed, totalCents: 1250, currency: "USD" });
    const at = (s: number) => new Date(placed.getTime() + s * 1000);
    for (let s = 2; s <= 20; s += 2) await remindUnacceptedOrders(at(s));
    await new Promise((r) => setTimeout(r, 0));
    expect(pushes.length).toBe(3); // at 6, 12 and 18 s
    expect(new Set(pushes.map((p) => p.tag))).toEqual(new Set(["order-NN-1"]));
    expect(pushes[0].title).toContain("New order waiting · $12.50");
    expect(pushes[0].body).toContain("1 min");
  });

  it("stops once the order is accepted", async () => {
    const { remindUnacceptedOrders } = await import("@/server/order-reminders");
    const placed = new Date("2026-12-22T13:00:00Z");
    orders.push({ id: "o2", reference: "NN-2", restaurantId: "r1", createdAt: placed, totalCents: 500, currency: "USD" });
    await remindUnacceptedOrders(new Date(placed.getTime() + 7000));
    orders.length = 0; // accepted: no longer waiting
    await remindUnacceptedOrders(new Date(placed.getTime() + 14000));
    await new Promise((r) => setTimeout(r, 0));
    expect(pushes.length).toBe(1);
  });
});
