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

  it("alerts once per minute while an order waits, never twice for the same minute", async () => {
    const { remindUnacceptedOrders } = await import("@/server/order-reminders");
    const placed = new Date("2026-12-22T12:00:00Z");
    orders.push({ id: "o1", reference: "NN-1", restaurantId: "r1", createdAt: placed, totalCents: 1250, currency: "USD" });
    const at = (s: number) => new Date(placed.getTime() + s * 1000);
    await remindUnacceptedOrders(at(62));
    await remindUnacceptedOrders(at(92)); // same minute: nothing new
    await remindUnacceptedOrders(at(122));
    await new Promise((r) => setTimeout(r, 0));
    expect(pushes.map((p) => p.tag)).toEqual(["order-NN-1-r1", "order-NN-1-r2"]);
    expect(pushes[0].title).toContain("New order waiting · $12.50");
    expect(pushes[1].body).toContain("2 min");
  });
});
