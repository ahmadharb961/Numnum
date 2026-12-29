import { NextResponse } from "next/server";
import { APP_LINK_PREFIXES } from "@/lib/app-link-paths";

// Tells iPhones that numnum.me's shared links (reels, dishes, restaurants…) open in the numnum app.
// The Apple team ID is the one the push notifications already use (APNS_TEAM_ID).
export const dynamic = "force-dynamic";

export function GET() {
  const team = process.env.APNS_TEAM_ID?.trim();
  if (!team) return new NextResponse("Not found", { status: 404 });
  const components = APP_LINK_PREFIXES.map((p) => ({ "/": p.endsWith("/") ? `${p}*` : p }));
  return NextResponse.json(
    { applinks: { details: [{ appIDs: [`${team}.me.numnum.app`], components }] } },
    { headers: { "cache-control": "public, max-age=3600" } },
  );
}
