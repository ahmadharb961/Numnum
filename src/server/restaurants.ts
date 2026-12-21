import "server-only";
import { prisma } from "./db";
import { slugify } from "@/lib/slug";
import { normalizeZones } from "@/lib/geo";
import { setupHref } from "@/lib/setup-steps";

export async function uniqueSlug(name: string, excludeId?: string) {
  const base = slugify(name);
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    const hit = await prisma.restaurant.findUnique({ where: { slug }, select: { id: true } });
    if (!hit || hit.id === excludeId) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export type ChecklistStep = { key: string; label: string; done: boolean; href: string };

export async function onboardingChecklist(restaurantId: string): Promise<ChecklistStep[]> {
  const [r, withPhotos] = await Promise.all([
    prisma.restaurant.findUnique({
      where: { id: restaurantId },
      include: { _count: { select: { menuItems: { where: { archived: false } }, reels: true } } },
    }),
    prisma.menuItem.count({ where: { restaurantId, archived: false, images: { some: {} } } }),
  ]);
  // Deleted while its dashboard was loading: no checklist rather than an error page.
  if (!r) return [];
  // In the order of the guided setup (/dashboard/setup): the first reel before going live.
  return [
    { key: "info", label: "Restaurant information", done: !!(r.displayName && r.address && r.area && r.city && r.description && r.logoUrl && r.coverUrl), href: setupHref("info") },
    { key: "phone", label: "Restaurant phone for order questions", done: !!r.phone, href: setupHref("info") },
    { key: "location", label: "Pin your restaurant on the map", done: r.latitude != null && r.longitude != null, href: setupHref("delivery") },
    { key: "fulfillment", label: "Delivery zones & pickup", done: (r.deliveryEnabled && normalizeZones(r.deliveryZones).length > 0) || (!r.deliveryEnabled && r.pickupEnabled), href: setupHref("delivery") },
    // A dish only shows to customers once it has a photo, so the menu counts once one dish has one.
    { key: "menu", label: "Add your menu", done: withPhotos > 0, href: setupHref("menu") },
    { key: "photos", label: "Add a photo to every dish", done: r._count.menuItems > 0 && withPhotos === r._count.menuItems, href: setupHref("photos") },
    { key: "reels", label: "Upload your first reel", done: r._count.reels > 0, href: setupHref("reel") },
    { key: "agreement", label: "Accept the commission agreement", done: !!r.agreementAcceptedAt, href: setupHref("live") },
    { key: "publish", label: "Publish your profile", done: r.status === "ACTIVE" || r.status === "PENDING_APPROVAL", href: setupHref("live") },
  ];
}

export function publicRestaurantWhere() {
  return { status: "ACTIVE" as const };
}
