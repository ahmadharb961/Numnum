import type { Metadata } from "next";
import { requireAdmin } from "@/server/auth";
import { prisma } from "@/server/db";
import { adReels, adRows, bookedOpeningDays, getAdPrices } from "@/server/ads";
import { beirutToday } from "@/lib/ads";
import { AdBookingForm, AdList, AdPricesForm } from "@/components/ads-manager";

export const metadata: Metadata = { title: "Ads" };
export const dynamic = "force-dynamic";

export default async function AdminAdsPage() {
  await requireAdmin();
  const [prices, ads, booked, restaurants] = await Promise.all([
    getAdPrices(),
    adRows({}, 200),
    bookedOpeningDays(),
    prisma.restaurant.findMany({ where: { status: "ACTIVE" }, orderBy: { displayName: "asc" }, select: { id: true, displayName: true }, take: 2000 }),
  ]);
  const reels = await adReels(restaurants.map((r) => r.id));
  const withReels = restaurants.map((r) => ({ id: r.id, name: r.displayName, reels: reels.filter((x) => x.restaurantId === r.id) }));
  const requests = ads.filter((a) => a.status === "REQUESTED" || (a.status === "AWAITING_PAYMENT" && a.paymentSubmittedAt));
  const others = ads.filter((a) => !requests.includes(a));
  const box = "rounded-2xl border border-black/10 bg-white p-5";
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-black">Ads</h1>
        <p className="text-sm text-ink-muted">Opening ad, sponsored reels in the feed and the featured restaurant. Restaurants request them from Dashboard → Promote. After you approve, they pay in advance by Whish; confirm the payment and the ad runs.</p>
      </div>
      <section className={box}>
        <h2 className="mb-3 text-lg font-extrabold">Prices per day</h2>
        <AdPricesForm prices={prices} />
      </section>
      <section className={box}>
        <h2 className="mb-3 text-lg font-extrabold">To do: requests and payments ({requests.length})</h2>
        <AdList ads={requests} admin showRestaurant />
      </section>
      <section className={box}>
        <h2 className="mb-3 text-lg font-extrabold">Book an ad for a restaurant</h2>
        <AdBookingForm prices={prices} today={beirutToday()} booked={booked} restaurants={withReels} />
      </section>
      <section className={box}>
        <h2 className="mb-3 text-lg font-extrabold">All ads</h2>
        <AdList ads={others} admin showRestaurant />
      </section>
    </div>
  );
}
