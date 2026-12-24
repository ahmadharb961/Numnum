import { NextResponse } from "next/server";
import { getRestaurantContext } from "@/server/auth";
import { restoLive } from "@/server/resto-overview";

export const dynamic = "force-dynamic";

/** The restaurant overview's live strip, refreshed every 10 s while the page is open. */
export async function GET() {
  const ctx = await getRestaurantContext();
  if (!ctx) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const data = await restoLive(ctx.restaurant.id, ctx.restaurant.slug);
  return NextResponse.json(data, { headers: { "cache-control": "no-store" } });
}
