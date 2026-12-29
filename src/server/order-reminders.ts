import "server-only";
import { prisma } from "./db";
import { pushToRestaurantStaff } from "./push";
import { formatMoney } from "@/lib/money";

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
