import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { getCreatorActor, getRestaurantContext, canAccess } from "@/server/auth";
import { r2Configured, r2Exists, r2PresignPut } from "@/server/r2";
import { phoneHlsKey, phoneHlsUrl } from "@/server/hls-copy";

export const runtime = "nodejs";

/** Files a reel's package may have: the main playlist, and per quality its playlist, init and pieces. */
const PATH = /^(master\.m3u8|v(720|480|360)\/(index\.m3u8|init\.mp4|s\d{1,4}\.m4s))$/;
const MAX_FILES = 600;

async function ownAsset(req: NextRequest) {
  const assetId = req.nextUrl.searchParams.get("assetId") ?? "";
  if (req.nextUrl.searchParams.get("scope") === "creator") {
    const user = await getCreatorActor();
    const creator = user && (await prisma.creator.findUnique({ where: { userId: user.id }, select: { status: true } }));
    if (!user || creator?.status !== "APPROVED") return null;
    return prisma.mediaAsset.findFirst({ where: { id: assetId, restaurantId: null, uploadedById: user.id, kind: "VIDEO" }, select: { id: true } });
  }
  const ctx = await getRestaurantContext();
  if (!ctx || !canAccess(ctx.staffRole, "MANAGER")) return null;
  return prisma.mediaAsset.findFirst({ where: { id: assetId, restaurantId: ctx.restaurant.id, kind: "VIDEO" }, select: { id: true } });
}

/**
 * A reel's automatic-quality package, made on the uploader's phone (see lib/hls-package.ts).
 * - POST {files}: one-time links to upload each file straight to R2 (same permission as the upload).
 * - POST ?done=1: once the files are there, reels made from this video play the package.
 */
export async function POST(req: NextRequest) {
  if (!r2Configured()) return new NextResponse("Not available", { status: 503 });
  const asset = await ownAsset(req);
  if (!asset) return new NextResponse("Not found", { status: 404 });

  if (req.nextUrl.searchParams.get("done")) {
    if (!(await r2Exists(phoneHlsKey(asset.id)))) return new NextResponse("Not uploaded", { status: 409 });
    await prisma.reel.updateMany({ where: { videoAssetId: asset.id }, data: { mp4Url: phoneHlsUrl(asset.id) } });
    return NextResponse.json({ ok: true });
  }

  const body = (await req.json().catch(() => null)) as { files?: unknown } | null;
  const files = Array.isArray(body?.files) ? body.files : [];
  if (!files.length || files.length > MAX_FILES || !files.every((f): f is string => typeof f === "string" && PATH.test(f)) || !files.includes("master.m3u8")) {
    return new NextResponse("Bad file list", { status: 400 });
  }
  const urls: Record<string, string> = {};
  for (const f of files) urls[f] = await r2PresignPut(`hls/a-${asset.id}/${f}`);
  return NextResponse.json({ urls });
}
