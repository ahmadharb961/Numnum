import { errorResponse, json } from "@/server/http";
import { getPublicRestaurant } from "@/server/restaurant-public";
import { isOpenAt, type OpeningHours } from "@/lib/hours";

/** Restaurant summary + menu for the desktop restaurant panel next to the reels. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const data = await getPublicRestaurant((await params).id, "id");
    if (!data) return json({ error: "Restaurant not available" }, 404);
    const { restaurant: x, sections } = data;
    return json({
      description: x.description,
      openNow: x.orderingEnabled ? isOpenAt(x.openingHours as OpeningHours) : false,
      reelCount: x._count.reels,
      sections: sections.map((s) => ({ id: s.id, name: s.name, items: s.items.map((i) => ({ id: i.id, name: i.name, priceCents: i.priceCents, currency: i.currency, available: i.available, image: i.image?.thumbUrl ?? i.image?.url ?? null })) })),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
