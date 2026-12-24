import { NextResponse } from "next/server";
import { getCurrentUser, hasRole } from "@/server/auth";
import { prisma } from "@/server/db";
import { liveStats } from "@/server/presence";
import { dayMoney } from "@/server/ceo";
import { beirutToday } from "@/lib/ads";

export const dynamic = "force-dynamic";

/** The owner overview's live strip: visitors now, orders in the kitchen, today's money, latest orders. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me || !hasRole(me, "ADMIN")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const [live, today, active, latest] = await Promise.all([
    liveStats(),
    dayMoney(beirutToday()),
    prisma.order.count({ where: { status: { in: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "READY_FOR_PICKUP"] } } }),
    prisma.order.findMany({
      orderBy: { createdAt: "desc" },
      take: 6,
      select: { id: true, reference: true, status: true, totalCents: true, currency: true, createdAt: true, fulfillment: true, restaurant: { select: { displayName: true } } },
    }),
  ]);
  return NextResponse.json(
    {
      live,
      today,
      activeOrders: active,
      latest: latest.map((o) => ({ ...o, restaurant: o.restaurant.displayName, createdAt: o.createdAt.toISOString() })),
      at: new Date().toISOString(),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
