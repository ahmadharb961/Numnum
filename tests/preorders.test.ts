import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { Prisma } from "@prisma/client";
import { autoCompleteStaleOrders, createOrder, customerCancelOrder, restaurantOrderAction } from "@/server/orders";
import { remindPreordersToday } from "@/server/order-reminders";
import { clampNotice, endOfBeirutDay, isBookableSlot, noticeText, preorderHours, preorderSlots, slotLabel } from "@/lib/preorder";
import { DEFAULT_SETTINGS } from "@/server/settings";
import { makeCustomer, makeRestaurant, orderPayload, resetDb } from "./helpers";

const HOUR = 3600_000;
// Wed 6 Jan 2027, 10:00 in Beirut (UTC+2).
const NOW = new Date("2027-01-06T08:00:00Z");
const hours = { mon: [{ open: "11:00", close: "22:00" }], tue: [{ open: "11:00", close: "22:00" }], wed: [{ open: "11:00", close: "22:00" }], thu: [{ open: "11:00", close: "22:00" }], fri: [{ open: "11:00", close: "22:00" }], sat: [{ open: "11:00", close: "22:00" }], sun: [{ open: "11:00", close: "22:00" }] };

describe("pre-order times", () => {
  it("notice is 3 hours to 3 days", () => {
    expect(clampNotice(1)).toBe(3);
    expect(clampNotice(500)).toBe(72);
    expect(clampNotice("24")).toBe(24);
    expect(noticeText(3)).toEqual({ k: "{n}h", v: { n: 3 } });
    expect(noticeText(48)).toEqual({ k: "{n} days", v: { n: 2 } });
  });

  it("a dish is a pre-order only while the restaurant takes pre-orders", () => {
    expect(preorderHours({ preorderOnly: true }, { preorderEnabled: true, preorderNoticeHours: 24 })).toBe(24);
    expect(preorderHours({ preorderOnly: true }, { preorderEnabled: false, preorderNoticeHours: 24 })).toBeNull();
    expect(preorderHours({ preorderOnly: false }, { preorderEnabled: true, preorderNoticeHours: 24 })).toBeNull();
  });

  it("offers whole-hour slots after the notice, inside opening hours, up to a week ahead", () => {
    const slots = preorderSlots(hours, 3, NOW);
    // 10:00 + 3h = 13:00 Beirut today is the first slot; the last of a day starts at 21:00 (closes 22:00).
    expect(slotLabel(slots[0])).toMatch(/Wed 6 Jan · 13:00 – 14:00/);
    expect(slots.every((s) => s.getTime() % HOUR === 0)).toBe(true);
    const wed = slots.filter((s) => slotLabel(s).startsWith("Wed 6 Jan"));
    expect(wed.length).toBe(9); // 13:00 … 21:00
    expect(slots.at(-1)!.getTime()).toBeLessThanOrEqual(NOW.getTime() + 7 * 24 * HOUR);
    // 24h notice: nothing today; first slot tomorrow at 11:00 (opening).
    const day = preorderSlots(hours, 24, NOW);
    expect(slotLabel(day[0])).toMatch(/Thu 7 Jan · 11:00/);
  });

  it("a place open around the clock still gets pre-orders only 08:00 to 23:00", () => {
    const always = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ open: "00:00", close: "00:00" }]]));
    const fri = preorderSlots(always, 24, NOW).filter((s) => slotLabel(s).startsWith("Fri 8 Jan")).map((s) => slotLabel(s).match(/· (\d\d:\d\d)/)![1]);
    expect(fri[0]).toBe("08:00");
    expect(fri.at(-1)).toBe("22:00");
    expect(fri.length).toBe(15);
  });

  it("with no opening hours set, slots run 09:00 to 21:00", () => {
    const slots = preorderSlots(null, 24, NOW);
    expect(slotLabel(slots[0])).toMatch(/Thu 7 Jan · 10:00/);
    expect(slots.filter((s) => slotLabel(s).startsWith("Fri 8 Jan")).map((s) => slotLabel(s).match(/· (\d\d:\d\d)/)![1])).toEqual(["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00", "20:00"]);
  });

  it("only accepts a slot the customer could have picked", () => {
    const ok = preorderSlots(hours, 24, NOW)[0];
    expect(isBookableSlot(ok, hours, 24, NOW)).toBe(true);
    expect(isBookableSlot(new Date(ok.getTime() + 30 * 60_000), hours, 24, NOW)).toBe(false); // not on the hour
    expect(isBookableSlot(new Date(NOW.getTime() + 4 * HOUR), hours, 24, NOW)).toBe(false); // too soon
    expect(isBookableSlot(new Date("2027-01-08T03:00:00Z"), hours, 24, NOW)).toBe(false); // 05:00, closed
    expect(isBookableSlot(new Date("2027-01-20T10:00:00Z"), hours, 24, NOW)).toBe(false); // more than a week
  });

  it("today ends at midnight Beirut", () => {
    expect(endOfBeirutDay(NOW).toISOString()).toBe("2027-01-06T22:00:00.000Z");
  });
});

describe("placing a pre-order", () => {
  let userId: string;
  beforeEach(async () => {
    await resetDb();
    userId = (await makeCustomer()).id;
  });
  const meta = () => ({ deviceKey: "device-pre-aaaaaaaaaaaa", ipHash: null, userId });
  const key = (s: string) => `test-pre-${s}-${"x".repeat(16)}`;

  async function setup(enabled = true) {
    const f = await makeRestaurant();
    await prisma.restaurant.update({ where: { id: f.restaurant.id }, data: { preorderEnabled: enabled, preorderNoticeHours: 24, openingHours: hours } });
    await prisma.menuItem.update({ where: { id: f.fries.id }, data: { preorderOnly: true } });
    return f;
  }
  const firstSlot = () => preorderSlots(hours, 24)[0];

  it("needs a delivery time, then saves it; the order-now dishes come with it", async () => {
    const f = await setup();
    await expect(createOrder(orderPayload(f, key("a")), meta())).rejects.toMatchObject({ fieldErrors: { scheduledFor: "Pick a time" } });
    const tooSoon = new Date(Math.ceil((Date.now() + 2 * HOUR) / HOUR) * HOUR).toISOString();
    await expect(createOrder({ ...orderPayload(f, key("b")), scheduledFor: tooSoon }, meta())).rejects.toMatchObject({ fieldErrors: { scheduledFor: "Pick a time" } });
    const at = firstSlot();
    const o = await createOrder({ ...orderPayload(f, key("c")), scheduledFor: at.toISOString() }, meta());
    const saved = await prisma.order.findUniqueOrThrow({ where: { reference: o.reference }, include: { items: true } });
    expect(saved.scheduledFor?.toISOString()).toBe(at.toISOString());
    expect(saved.items.length).toBe(2);
    const n = await prisma.notification.findFirstOrThrow({ where: { restaurantId: f.restaurant.id, type: "NEW_ORDER" } });
    expect(n.title).toMatch(/pre-order/i);
  });

  it("without a pre-order dish (or with pre-orders off) the time is ignored and it's a normal order", async () => {
    const f = await setup(false);
    // A normal order needs the restaurant open now: no hours set means always open (the test can run at any time of day).
    await prisma.restaurant.update({ where: { id: f.restaurant.id }, data: { openingHours: Prisma.DbNull } });
    const o = await createOrder({ ...orderPayload(f, key("d")), scheduledFor: firstSlot().toISOString() }, meta());
    expect((await prisma.order.findUniqueOrThrow({ where: { reference: o.reference } })).scheduledFor).toBeNull();
  });

  it("accepting confirms the slot (no minutes); the customer can't cancel after that", async () => {
    const f = await setup();
    const o = await createOrder({ ...orderPayload(f, key("e")), scheduledFor: firstSlot().toISOString() }, meta());
    const order = await prisma.order.findUniqueOrThrow({ where: { reference: o.reference } });
    await restaurantOrderAction(f.restaurant.id, f.user.id, order.id, "ACCEPT");
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe("ACCEPTED");
    expect(after.estimatedMinutes).toBeNull();
    await expect(customerCancelOrder(o.reference, { userId, deviceKey: null })).rejects.toThrow(/already accepted/);
  });

  it("isn't auto-completed before its day, and the restaurant is reminded once on the day", async () => {
    const f = await setup();
    const at = firstSlot();
    const o = await createOrder({ ...orderPayload(f, key("f")), scheduledFor: at.toISOString() }, meta());
    const order = await prisma.order.findUniqueOrThrow({ where: { reference: o.reference } });
    await restaurantOrderAction(f.restaurant.id, f.user.id, order.id, "ACCEPT");
    // Accepted long ago (as if days before): still open while its slot is ahead.
    await prisma.order.update({ where: { id: order.id }, data: { acceptedAt: new Date(Date.now() - 48 * HOUR) } });
    expect(await autoCompleteStaleOrders(DEFAULT_SETTINGS)).toBe(0);
    // Two hours before the slot: one reminder, not two.
    const before = new Date(at.getTime() - 2 * HOUR);
    await remindPreordersToday(before);
    await remindPreordersToday(before);
    expect(await prisma.notification.count({ where: { restaurantId: f.restaurant.id, type: "PREORDER_TODAY" } })).toBe(1);
    // Well after its slot it is completed like any order.
    expect(await autoCompleteStaleOrders(DEFAULT_SETTINGS, new Date(at.getTime() + 7 * HOUR))).toBe(1);
  });
});
