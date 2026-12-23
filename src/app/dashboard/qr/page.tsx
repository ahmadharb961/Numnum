import type { Metadata } from "next";
import { requireRestaurant } from "@/server/auth";
import { DashPage } from "@/components/dashboard/page";
import { RestaurantQr } from "@/components/dashboard/restaurant-qr";
import { getT } from "@/i18n/server";
import { qrSvgServer } from "@/server/qr";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("QR code") };
}

export default async function QrPage() {
  const t = await getT();
  const ctx = await requireRestaurant();
  const base = (process.env.APP_URL || "https://numnum.me").replace(/\/+$/, "");
  const url = `${base}/r/${ctx.restaurant.slug}`;
  const svg = await qrSvgServer(url).catch(() => undefined);
  return (
    <DashPage title={t("Your QR code")} description={t("Put it on your tables, door, packaging and Instagram. Scanning it opens your numnum profile, where people watch your reels and order.")}>
      <RestaurantQr svg={svg} url={url} name={ctx.restaurant.displayName} logoUrl={ctx.restaurant.logoUrl} slug={ctx.restaurant.slug} />
    </DashPage>
  );
}
