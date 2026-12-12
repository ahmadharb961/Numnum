import type { Metadata } from "next";
import { requireRestaurant } from "@/server/auth";
import { prisma } from "@/server/db";
import { DashPage } from "@/components/dashboard/page";
import { CsvImporter } from "@/components/dashboard/csv-importer";
import { MenuImporter } from "@/components/dashboard/menu-importer";
import { menuPhotoAvailable } from "@/server/menu-photo";
import { formatDateTime } from "@/lib/utils";
import { getLocale, getT } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Import menu") };
}

export default async function ImportPage() {
  const t = await getT();
  const lang = await getLocale();
  const ctx = await requireRestaurant("MANAGER");
  const history = await prisma.menuImport.findMany({ where: { restaurantId: ctx.restaurant.id }, orderBy: { createdAt: "desc" }, take: 5 });
  return (
    <DashPage title={t("Import menu")} description={t("Bring your whole menu in at once. Import again anytime to update prices and descriptions — photos, reels and reviews are kept.")}>
      <MenuImporter photosAvailable={menuPhotoAvailable()} />
      <h2 className="mb-3 mt-8 font-bold">{t("Or upload a CSV file")}</h2>
      <CsvImporter currency={ctx.restaurant.currency} />
      {history.length > 0 && (
        <div className="card mt-6 p-4">
          <h2 className="mb-2 font-bold">{t("Recent imports")}</h2>
          <ul className="divide-y divide-black/5 text-sm">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-semibold">{h.fileName}</span>
                <span className="text-ink-muted">
                  {formatDateTime(h.createdAt, lang)} · {h.created} created · {h.updated} updated · {h.skipped} skipped
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </DashPage>
  );
}
