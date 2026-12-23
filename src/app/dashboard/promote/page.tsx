import type { Metadata } from "next";
import { requireRestaurant } from "@/server/auth";
import { adReels, adRows, bookedOpeningDays, getAdPrices } from "@/server/ads";
import { beirutToday } from "@/lib/ads";
import { DashPage, Section } from "@/components/dashboard/page";
import { AdBookingForm, AdList } from "@/components/ads-manager";
import { Alert } from "@/components/ui/misc";
import { getT } from "@/i18n/server";
import { getSettings, realWhish } from "@/server/settings";
import { formatPhone, normalizePhone } from "@/lib/phone";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Promote") };
}
export const dynamic = "force-dynamic";

export default async function PromotePage() {
  const t = await getT();
  const ctx = await requireRestaurant("MANAGER");
  const r = ctx.restaurant;
  const [prices, reels, ads, booked, settings] = await Promise.all([getAdPrices(), adReels([r.id]), adRows({ restaurantId: r.id }), bookedOpeningDays(), getSettings()]);
  const w = realWhish(settings.whish);
  const n = normalizePhone(w.whishNumber);
  const whish = { name: w.recipientName, number: n.ok ? formatPhone(n.e164) : w.whishNumber, restaurant: r.displayName };
  return (
    <DashPage title={t("Promote")} description={t("Ads put your food in front of more customers. Pick an ad and the days: numnum approves it, you pay in advance by Whish, and it runs.")}>
      {r.status !== "ACTIVE" && <Alert tone="amber">{t("Ads start running once your restaurant is live on numnum.")}</Alert>}
      {r.restrictPromotion && <Alert tone="red">{t("Ads are paused while an invoice is overdue. Pay it in Billing and they run again.")}</Alert>}
      <Section title={t("Book an ad")}>
        <AdBookingForm prices={prices} today={beirutToday()} booked={booked} reels={reels} />
      </Section>
      <Section title={t("Your ads")}>
        <AdList ads={ads} whish={whish} />
      </Section>
    </DashPage>
  );
}
