import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db";
import { getRestaurantContext } from "@/server/auth";

/**
 * Marks one restaurant notification read. Called in the background when a notification is tapped,
 * so its page opens straight away instead of waiting for this.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getRestaurantContext();
  if (!ctx) return new Response("Not found", { status: 404 });
  const { id } = await params;
  const { count } = await prisma.notification.updateMany({ where: { id, restaurantId: ctx.restaurant.id, audience: "RESTAURANT", readAt: null }, data: { readAt: new Date() } });
  if (count) revalidatePath("/dashboard", "layout");
  return new Response(null, { status: 204 });
}
