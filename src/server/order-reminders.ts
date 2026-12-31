import "server-only";
import { prisma } from "./db";
import { pushToRestaurantStaff } from "./push";
import { formatMoney } from "@/lib/money";
import { TIMEZONE } from "@/lib/hours";
import { beirutDay, slotLabel } from "@/lib/preorder";
import { notifyRestaurant } from "./notifications";

/**
 * A new order nobody has accepted keeps ringing the restaurant's phones, like a phone call, until
 * someone accepts (or rejects) it: every few seconds, with numnum's ring. With the app closed a
 * phone can only play one short sound per notification, so the ring is sent again and again. Each
 * one replaces the last on screen (same tag), so the phone shows one notification, not a pile.
 * After MAX_MINUTES it stops: an order still waiting by then was missed (or the place is closed).
 */
export const RING_EVERY_S = 6;
export const MAX_MINUTES = 30;
const lastRing = new Map<string, number>();

export async function remindUnacceptedOrders(now = new Date()) {
  const t = now.getTime();
  const waiting = await prisma.order.findMany({
    where: { status: "PLACED", createdAt: { gte: new Date(t - MAX_MINUTES * 60_000), lte: new Date(t - (RING_EVERY_S - 1) * 1000) } },
    select: { id: true, reference: true, restaurantId: true, createdAt: true, totalCents: true, currency: true },
    take: 200,
  });
  const still = new Set<string>();
  for (const o of waiting) {
    still.add(o.id);
    const last = lastRing.get(o.id) ?? o.createdAt.getTime();
    if (t - last < (RING_EVERY_S - 0.5) * 1000) continue;
    lastRing.set(o.id, t);
    const minutes = Math.max(1, Math.ceil((t - o.createdAt.getTime()) / 60_000));
    void pushToRestaurantStaff(o.restaurantId, (tr) => ({
      title: `🔔 ${tr("New order waiting · {total}", { total: formatMoney(o.totalCents, o.currency) })}`,
      body: tr("Not accepted yet ({n} min). Tap to accept it.", { n: minutes }),
      url: `/dashboard/orders?ref=${o.reference}`,
      // The new-order notification's own tag: each ring replaces it instead of adding another.
      tag: `order-${o.reference}`,
      ring: true,
    })).catch((e) => console.error("[orders] reminder", o.reference, e));
  }
  // Accepted, rejected or too old: forget it.
  for (const id of lastRing.keys()) if (!still.has(id)) lastRing.delete(id);
}

/**
 * Accepted pre-orders: on the delivery day (from 08:00 Beirut, or 3 hours before the slot if it's
 * earlier than that) the restaurant gets one reminder to start preparing. Never throws.
 */
export async function remindPreordersToday(now = new Date()) {
  const due = await prisma.order.findMany({
    where: { status: { in: ["ACCEPTED", "PREPARING"] }, scheduledFor: { gt: now, lte: new Date(now.getTime() + 24 * 3600_000) }, preorderRemindedAt: null },
    select: { id: true, reference: true, restaurantId: true, scheduledFor: true },
    take: 200,
  });
  const today = beirutDay(now);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, hour: "2-digit", hourCycle: "h23" }).format(now));
  for (const o of due) {
    const at = o.scheduledFor!;
    const soon = at.getTime() - now.getTime() <= 3 * 3600_000;
    if (!soon && !(beirutDay(at) === today && hour >= 8)) continue;
    const claimed = await prisma.order.updateMany({ where: { id: o.id, preorderRemindedAt: null }, data: { preorderRemindedAt: now } });
    if (!claimed.count) continue;
    const when = slotLabel(at);
    await notifyRestaurant(o.restaurantId, {
      type: "PREORDER_TODAY",
      title: { k: "Pre-order {ref} is due today", v: { ref: o.reference } },
      body: { k: "Deliver it {when}.", v: { when } },
      link: `/dashboard/orders?ref=${o.reference}`,
    }).catch((e) => console.error("[orders] pre-order reminder", o.reference, e));
    void pushToRestaurantStaff(o.restaurantId, (tr) => ({
      title: `📅 ${tr("Pre-order {ref} is due today", { ref: o.reference })}`,
      body: tr("Deliver it {when}.", { when }),
      url: `/dashboard/orders?ref=${o.reference}`,
      tag: `preorder-${o.reference}`,
    })).catch(() => {});
  }
}
