import { openingAd } from "@/server/ads";
import { customerLocation } from "@/server/location";
import { getBlocks } from "@/server/blocks";
import { errorResponse, json } from "@/server/http";

/** Today's opening ad for this customer (null: none). */
export async function GET() {
  try {
    const [loc, blocks] = await Promise.all([customerLocation(), getBlocks()]);
    return json({ ad: await openingAd(loc, new Set(blocks.restaurantIds)) });
  } catch (e) {
    return errorResponse(e);
  }
}
