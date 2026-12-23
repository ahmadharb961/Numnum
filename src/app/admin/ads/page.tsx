import type { Metadata } from "next";
import Link from "@/components/link";
import { Plus } from "lucide-react";
import { requireAdmin } from "@/server/auth";
import { prisma } from "@/server/db";
import { adReels, adRows, bookedOpeningDays, getAdPrices } from "@/server/ads";
import { beirutDayStart, beirutToday } from "@/lib/ads";
import { formatMoney } from "@/lib/money";
import { AdBoard, AdBookingForm, AdList, AdPricesForm } from "@/components/ads-manager";
import { DashPage, Section } from "@/components/dashboard/page";
import { StatCard } from "@/components/ui/misc";
import { buttonClass } from "@/components/ui/button";

export const metadata: Metadata = { title: "Ads" };
export const dynamic = "force-dynamic";

export default async function AdminAdsPage() {
  await requireAdmin();
  const today = beirutToday();
  const monthStart = beirutDayStart(`${today.slice(0, 7)}-01`);
  const [prices, ads, booked, restaurants, month] = await Promise.all([
    getAdPrices(),
    adRows({}, 200),
    bookedOpeningDays(),
    prisma.restaurant.findMany({ where: { status: "ACTIVE" }, orderBy: { displayName: "asc" }, select: { id: true, displayName: true }, take: 2000 }),
    prisma.adCampaign.aggregate({ where: { paidAt: { gte: monthStart }, status: { not: "REJECTED" } }, _sum: { priceCents: true }, _count: true }),
  ]);
  const reels = await adReels(restaurants.map((r) => r.id));
  const withReels = restaurants.map((r) => ({ id: r.id, name: r.displayName, reels: reels.filter((x) => x.restaurantId === r.id) }));
  const todo = ads.filter((a) => a.status === "REQUESTED" || (a.status === "AWAITING_PAYMENT" && a.paymentSubmittedAt));
  const rest = ads.filter((a) => !todo.includes(a));
  const now = Date.now();
  const running = ads.filter((a) => a.status === "APPROVED" && Date.parse(a.startDate) <= now && Date.parse(a.endDate) >= now);
  const unpaid = ads.filter((a) => a.status === "AWAITING_PAYMENT" && !a.paymentSubmittedAt);
  const sales = ads.reduce((n, a) => n + a.salesCents, 0);
  return (
    <DashPage
      title="Ads"
      description="Restaurants request ads from Dashboard → Promote. You approve, they pay in advance by Whish, you confirm the payment, and the ad runs."
      actions={
        <Link href="#book" className={buttonClass("primary", "md")}>
          <Plus className="h-4 w-4" /> Book an ad
        </Link>
      }
    >
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Running now" value={running.length} sub={running.length ? running.map((a) => a.restaurant).slice(0, 2).join(", ") : "No ad live right now"} tone={running.length ? "green" : undefined} />
        <StatCard label="To do" value={todo.length} sub={todo.length ? "Requests and payments to check" : "All caught up"} tone={todo.length ? "brand" : undefined} />
        <StatCard label="Paid this month" value={formatMoney(month._sum.priceCents ?? 0)} sub={`${month._count} ad${month._count === 1 ? "" : "s"}${unpaid.length ? ` · ${unpaid.length} waiting for payment` : ""}`} />
        <StatCard label="Sales from ads" value={formatMoney(sales)} sub="Orders after an ad tap" />
      </div>

      <Section title="To do" description={todo.length ? "Approve or reject requests, and confirm Whish payments." : undefined}>
        <AdList ads={todo} admin showRestaurant empty="Nothing to do: new requests and payments show up here." />
      </Section>

      <Section title="All ads">
        <AdBoard ads={rest} />
      </Section>

      <Section id="book" title="Book an ad for a restaurant" description="For a restaurant you've talked to. Tick Already paid if they paid you, or leave it and they'll be asked to pay by Whish.">
        <AdBookingForm prices={prices} today={today} booked={booked} restaurants={withReels} />
      </Section>

      <Section title="Prices per day" description="What restaurants see when they book. Changing a price doesn't change ads already booked.">
        <AdPricesForm prices={prices} />
      </Section>
    </DashPage>
  );
}
