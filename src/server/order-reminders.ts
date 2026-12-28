import "server-only";
import { prisma } from "./db";
import { pushToRestaurantStaff } from "./push";
import { formatMoney } from "@/lib/money";

/**
 * A new order nobody has accepted keeps alerting the restaurant's phones: once a minute for the
 * first 5 minutes. With the app closed, a phone plays its own short notification sound, which is
 * easy to miss in a busy kitchen; repeating it is what makes a missed order unlikely.
 */
const REMIND_AT_MINUTES = [1, 2, 3, 4, 5];
const sent = new Set<string>();

export async function remindUnacceptedOrders(now = new Date()) {
  const since = new Date(now.getTime() - (REMIND_AT_MINUTES.at(-1)! + 1) * 60_000);
  const waiting = await prisma.order.findMany({
    where: { status: "PLACED", createdAt: { gte: since, lte: new Date(now.getTime() - 55_000) } },
    select: { id: true, reference: true, restaurantId: true, createdAt: true, totalCents: true, currency: true },
    take: 200,
  });
  for (const o of waiting) {
    const minutes = Math.floor((now.getTime() - o.createdAt.getTime() + 5_000) / 60_000);
    const due = REMIND_AT_MINUTES.filter((m) => m <= minutes).at(-1);
    if (!due) continue;
    const key = `${o.id}:${due}`;
    if (sent.has(key)) continue;
    sent.add(key);
    void pushToRestaurantStaff(o.restaurantId, (t) => ({
      title: `🔔 ${t("New order waiting · {total}", { total: formatMoney(o.totalCents, o.currency) })}`,
      body: t("Not accepted yet ({n} min). Tap to accept it.", { n: due }),
      url: `/dashboard/orders?ref=${o.reference}`,
      // A new tag each time, so the phone alerts again instead of silently replacing the last one.
      tag: `order-${o.reference}-r${due}`,
      ring: true,
    })).catch((e) => console.error("[orders] reminder", o.reference, e));
  }
  if (sent.size > 5000) sent.clear();
}
