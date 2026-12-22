import { errorResponse, json, limit, readJson } from "@/server/http";
import { getBlocks } from "@/server/blocks";
import { voiceOrder, type Turn } from "@/server/voice-order";
import { isValidLatLng } from "@/lib/geo";

/** Voice ordering: a sentence in, cart lines out (the customer still checks and places the order). */
export async function POST(req: Request) {
  try {
    await limit("voice-order", 10, 60_000);
    await limit("voice-order-day", 100, 86_400_000);
    const body = await readJson<{ text?: unknown; lat?: unknown; lng?: unknown; history?: unknown }>(req, 12_000);
    // The conversation so far (Ask numnum remembers it, so "how much is it?" follows on).
    const history = (Array.isArray(body.history) ? body.history : [])
      .slice(-8)
      .filter((h): h is Turn => !!h && typeof h === "object" && (h.role === "user" || h.role === "assistant") && typeof h.text === "string" && !!h.text.trim());
    const gps = isValidLatLng(body.lat, body.lng) ? { lat: body.lat as number, lng: body.lng as number } : null;
    return json(await voiceOrder(typeof body.text === "string" ? body.text : "", (await getBlocks()).restaurantIds, gps, history));
  } catch (e) {
    return errorResponse(e);
  }
}
