import { NextResponse } from "next/server";
import { getRestaurantContext, canAccess } from "@/server/auth";
import { prisma } from "@/server/db";
import { addDays, beirutDayStart, beirutToday } from "@/lib/ads";
import { minorDigits } from "@/lib/money";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralize spreadsheet formulas.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** The restaurant's orders for the last N days as a spreadsheet (CSV), for their accountant. */
export async function GET(req: Request) {
  const ctx = await getRestaurantContext();
  if (!ctx || !canAccess(ctx.staffRole, "MANAGER")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const url = new URL(req.url);
  const days = [7, 30, 90, 365].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
  const today = beirutToday();
  const from = beirutDayStart(addDays(today, -(days - 1)));
  const orders = await prisma.order.findMany({
    where: { restaurantId: ctx.restaurant.id, createdAt: { gte: from } },
    orderBy: { createdAt: "asc" },
    take: 20_000,
    select: {
      reference: true, createdAt: true, status: true, fulfillment: true, customerName: true, deliveryArea: true, currency: true,
      subtotalCents: true, discountCents: true, deliveryFeeCents: true, totalCents: true,
      commission: { select: { commissionCents: true, status: true } },
      items: { select: { name: true, quantity: true } },
    },
  });
  const money = (c: number | null | undefined, cur: string) => (c == null ? "" : (c / 10 ** minorDigits(cur)).toFixed(minorDigits(cur)));
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const head = ["Order", "Date (Beirut)", "Status", "Type", "Customer", "Area", "Dishes", "Currency", "Subtotal", "Discount", "Delivery fee", "Total", "numnum commission"];
  const lines = orders.map((o) =>
    [
      o.reference,
      fmt.format(o.createdAt),
      o.status,
      o.fulfillment,
      o.customerName,
      o.deliveryArea ?? "",
      o.items.map((i) => `${i.quantity}x ${i.name}`).join("; "),
      o.currency,
      money(o.subtotalCents, o.currency),
      money(o.discountCents, o.currency),
      money(o.deliveryFeeCents, o.currency),
      money(o.totalCents, o.currency),
      o.commission && o.commission.status !== "VOIDED" ? money(o.commission.commissionCents, o.currency) : "",
    ]
      .map(cell)
      .join(","),
  );
  const csv = "\uFEFF" + [head.map(cell).join(","), ...lines].join("\r\n");
  const name = `numnum-${ctx.restaurant.slug}-orders-${addDays(today, -(days - 1))}-to-${today}.csv`;
  return new NextResponse(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}
