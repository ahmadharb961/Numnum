import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { getCreatorActor, getRestaurantContext, canAccess } from "@/server/auth";
import { lightVideoUrlFor, putLightVideo } from "@/server/storage";

export const runtime = "nodejs";

/** A light reel is at most this big (720p at about 2 Mbps: ~15 MB a minute; reels are up to 3 minutes). */
const MAX_BYTES = 60 * 1024 * 1024;

/**
 * The light copy of a reel, made on the uploader's phone (720p, ~2 Mbps, 1 s keyframes, fast start),
 * kept on numnum and played directly: half the data of Cloudflare's copy and one request to start.
 * Same permission as the Cloudflare upload. Reels made from this video switch to it at once.
 */
export async function POST(req: NextRequest) {
  const assetId = req.nextUrl.searchParams.get("assetId") ?? "";
  let asset;
  if (req.nextUrl.searchParams.get("scope") === "creator") {
    const user = await getCreatorActor();
    const creator = user && (await prisma.creator.findUnique({ where: { userId: user.id }, select: { status: true } }));
    if (!user || creator?.status !== "APPROVED") return new NextResponse("Unauthorized", { status: 401 });
    asset = await prisma.mediaAsset.findFirst({ where: { id: assetId, restaurantId: null, uploadedById: user.id, kind: "VIDEO" }, select: { id: true } });
  } else {
    const ctx = await getRestaurantContext();
    if (!ctx || !canAccess(ctx.staffRole, "MANAGER")) return new NextResponse("Unauthorized", { status: 401 });
    asset = await prisma.mediaAsset.findFirst({ where: { id: assetId, restaurantId: ctx.restaurant.id, kind: "VIDEO" }, select: { id: true } });
  }
  if (!asset) return new NextResponse("Not found", { status: 404 });

  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) return new NextResponse("File too large", { status: 413 });
  const data = Buffer.from(await req.arrayBuffer());
  if (data.byteLength < 1000 || data.byteLength > MAX_BYTES) return new NextResponse("Bad file", { status: 400 });
  // An MP4: "ftyp" box right at the start.
  if (data.subarray(4, 8).toString("latin1") !== "ftyp") return new NextResponse("Not an MP4", { status: 415 });

  await putLightVideo(asset.id, data);
  await prisma.reel.updateMany({ where: { videoAssetId: asset.id }, data: { mp4Url: lightVideoUrlFor(asset.id) } });
  return NextResponse.json({ ok: true });
}
