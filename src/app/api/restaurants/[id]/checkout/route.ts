import { prisma } from "@/server/db";
import { errorResponse, json } from "@/server/http";
import { isOpenAt, type OpeningHours } from "@/lib/hours";
import { normalizeZones } from "@/lib/geo";
import { clampNotice, preorderSlots } from "@/lib/preorder";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const r = await prisma.restaurant.findFirst({
      where: { id: (await params).id, status: "ACTIVE" },
      select: { id: true, displayName: true, slug: true, phone: true, currency: true, deliveryEnabled: true, pickupEnabled: true, minOrderCents: true, orderingEnabled: true, agreementAcceptedAt: true, openingHours: true, avgPrepMinutes: true, address: true, latitude: true, longitude: true, deliveryZones: true, preorderEnabled: true, preorderNoticeHours: true },
    });
    if (!r) return json({ error: "Restaurant not available" }, 404);
    const { agreementAcceptedAt, openingHours, deliveryZones, preorderEnabled, preorderNoticeHours, ...pub } = r;
    // Pre-orders: which dishes are ordered ahead, and the delivery slots a customer can pick.
    const preorder = preorderEnabled
      ? {
          noticeHours: clampNotice(preorderNoticeHours),
          itemIds: (await prisma.menuItem.findMany({ where: { restaurantId: r.id, preorderOnly: true, archived: false }, select: { id: true } })).map((m) => m.id),
          slots: preorderSlots(openingHours as OpeningHours, preorderNoticeHours).map((d) => d.toISOString()),
        }
      : null;
    const zones = normalizeZones(deliveryZones);
    return json({ ...pub, zones, deliveryEnabled: r.deliveryEnabled && zones.length > 0 && r.latitude != null, orderingEnabled: r.orderingEnabled && !!agreementAcceptedAt, openNow: isOpenAt(openingHours as OpeningHours), preorder });
  } catch (e) {
    return errorResponse(e);
  }
}
