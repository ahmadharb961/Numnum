import { NextResponse } from "next/server";
import { deviceId } from "@/server/request";
import { getCurrentUser } from "@/server/auth";
import { recordPresence, type Platform } from "@/server/presence";
import { rateLimit } from "@/server/rate-limit";

/** "I'm on numnum": sent every ~30 s by open customer pages (no personal data, only the anonymous device id). */
export async function POST(req: Request) {
  const id = await deviceId();
  if (!id) return new NextResponse(null, { status: 204 });
  if (!rateLimit(`presence:${id}`, 12, 60_000).ok) return new NextResponse(null, { status: 204 });
  const body = (await req.json().catch(() => ({}))) as { path?: unknown; platform?: unknown };
  const path = typeof body.path === "string" && body.path.startsWith("/") ? body.path.slice(0, 200) : "/";
  const platform: Platform = body.platform === "ios" || body.platform === "android" ? body.platform : "web";
  try {
    const user = await getCurrentUser();
    await recordPresence(id, user?.id ?? null, platform, path);
  } catch {
    // Presence is best-effort: never break a page over it.
  }
  return new NextResponse(null, { status: 204 });
}
