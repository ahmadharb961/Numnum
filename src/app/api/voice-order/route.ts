import { errorResponse, json, limit, readJson } from "@/server/http";
import { getBlocks } from "@/server/blocks";
import { voiceOrder, type CartIn, type Turn } from "@/server/voice-order";
import { isValidLatLng } from "@/lib/geo";

/** Voice ordering: a sentence in, cart lines out (the customer still checks and places the order). */
export async function POST(req: Request) {
  try {
    await limit("voice-order", 10, 60_000);
    await limit("voice-order-day", 100, 86_400_000);
    const body = await readJson<{ text?: unknown; lat?: unknown; lng?: unknown; history?: unknown; cart?: unknown }>(req, 24_000);
    // The conversation so far (Ask numnum remembers it, so "how much is it?" follows on).
    const history = (Array.isArray(body.history) ? body.history : [])
      .slice(-8)
      .filter((h): h is Turn => !!h && typeof h === "object" && (h.role === "user" || h.role === "assistant") && typeof h.text === "string" && !!h.text.trim());
    const gps = isValidLatLng(body.lat, body.lng) ? { lat: body.lat as number, lng: body.lng as number } : null;
    return json(await voiceOrder(typeof body.text === "string" ? body.text : "", (await getBlocks()).restaurantIds, gps, history, readCart(body.cart)));
  } catch (e) {
    return errorResponse(e);
  }
}

/** The cart the app sends, cut down to plain, bounded fields (it is only context for the AI). */
function readCart(raw: unknown): CartIn | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.restaurantId !== "string" || typeof c.restaurantName !== "string" || !Array.isArray(c.lines)) return null;
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
  const lines = c.lines.slice(0, 30).flatMap((l) => {
    if (!l || typeof l !== "object") return [];
    const x = l as Record<string, unknown>;
    const name = str(x.name, 80);
    const quantity = typeof x.quantity === "number" && Number.isFinite(x.quantity) ? Math.min(99, Math.max(1, Math.round(x.quantity))) : 1;
    const unitCents = typeof x.unitCents === "number" && Number.isFinite(x.unitCents) ? Math.max(0, Math.round(x.unitCents)) : 0;
    const summary = Array.isArray(x.summary) ? x.summary.slice(0, 8).map((s) => str(s, 40)).filter(Boolean) : [];
    return name ? [{ name, quantity, unitCents, summary, note: str(x.note, 120) || null }] : [];
  });
  return { restaurantId: c.restaurantId.slice(0, 40), restaurantName: c.restaurantName.slice(0, 80), lines };
}
