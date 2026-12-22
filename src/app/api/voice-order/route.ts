import { errorResponse, json, limit, readJson } from "@/server/http";
import { getBlocks } from "@/server/blocks";
import { voiceOrder } from "@/server/voice-order";
import { isValidLatLng } from "@/lib/geo";

/** Voice ordering: a sentence in, cart lines out (the customer still checks and places the order). */
export async function POST(req: Request) {
  try {
    await limit("voice-order", 10, 60_000);
    await limit("voice-order-day", 100, 86_400_000);
    const body = await readJson<{ text?: unknown; lat?: unknown; lng?: unknown }>(req, 4_000);
    const gps = isValidLatLng(body.lat, body.lng) ? { lat: body.lat as number, lng: body.lng as number } : null;
    return json(await voiceOrder(typeof body.text === "string" ? body.text : "", (await getBlocks()).restaurantIds, gps));
  } catch (e) {
    return errorResponse(e);
  }
}
