import type { Metadata } from "next";
import { Alert } from "@/components/ui/misc";
import Link from "@/components/link";
import { Plus, Upload, Image as ImageIcon } from "lucide-react";
import { requireRestaurant, canAccess } from "@/server/auth";
import { prisma } from "@/server/db";
import { getMainImages } from "@/server/menu";
import { DashPage } from "@/components/dashboard/page";
import { MenuManager } from "@/components/dashboard/menu-manager";
import { buttonClass } from "@/components/ui/button";
import { getT } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Menu") };
}

export default async function MenuPage({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const t = await getT();
  const ctx = await requireRestaurant();
  const r = ctx.restaurant;
  const showArchived = (await searchParams).archived === "1";
  const [categories, items] = await Promise.all([
    prisma.menuCategory.findMany({ where: { restaurantId: r.id }, orderBy: { sortOrder: "asc" }, include: { _count: { select: { items: { where: { archived: false } } } } } }),
    prisma.menuItem.findMany({ where: { restaurantId: r.id, archived: showArchived }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, sku: true, name: true, priceCents: true, currency: true, available: true, menuCategoryId: true, ratingAvg: true, ratingCount: true, preorderOnly: true, soldByWeight: true, _count: { select: { images: true, reels: true, customizations: true } } } }),
  ]);
  const images = await getMainImages(items.map((i) => i.id));
  const drafts = items.filter((i) => i._count.images === 0).length;
  const manager = canAccess(ctx.staffRole, "MANAGER");
  return (
    <DashPage
      title={t("Menu")}
      description={t(showArchived ? "{n} archived items · {c} categories" : "{n} active items · {c} categories", { n: items.length, c: categories.length })}
      actions={
        manager && (
          <>
            <Link href="/dashboard/menu/import" className={buttonClass("outline", "sm")}>
              <Upload className="h-4 w-4" /> {t("Import CSV")}
            </Link>
            <Link href="/dashboard/menu/photos" className={buttonClass("outline", "sm")}>
              <ImageIcon className="h-4 w-4" /> {t("Photos")}
            </Link>
            <Link href="/dashboard/menu/items/new" className={buttonClass("primary", "sm")}>
              <Plus className="h-4 w-4" /> {t("Add item")}
            </Link>
          </>
        )
      }
    >
      {!showArchived && drafts > 0 && (
        <Alert tone="amber" className="mb-4">
          {t(drafts === 1 ? "1 dish has no photo, so customers can't see it yet." : "{n} dishes have no photo, so customers can't see them yet.", { n: drafts })}{" "}
          <Link href="/dashboard/menu/photos" className="font-semibold underline">
            {t("Add photos")}
          </Link>
        </Alert>
      )}
      <MenuManager
        manager={manager}
        showArchived={showArchived}
        categories={categories.map((c) => ({ id: c.id, name: c.name, count: c._count.items }))}
        items={items.map((i) => ({ ...i, image: images.get(i.id)?.thumbUrl ?? images.get(i.id)?.url ?? null }))}
      />
    </DashPage>
  );
}
