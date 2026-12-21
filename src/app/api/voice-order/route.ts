import { errorResponse, json, limit, readJson } from "@/server/http";
import { getBlocks } from "@/server/blocks";
import { voiceOrder } from "@/server/voice-order";

/** Voice ordering: a sentence in, cart lines out (the customer still checks and places the order). */
export async function POST(req: Request) {
  try {
    await limit("voice-order", 10, 60_000);
    await limit("voice-order-day", 100, 86_400_000);
    const body = await readJson<{ text?: unknown }>(req, 4_000);
    return json(await voiceOrder(typeof body.text === "string" ? body.text : "", (await getBlocks()).restaurantIds));
  } catch (e) {
    return errorResponse(e);
  }
}
