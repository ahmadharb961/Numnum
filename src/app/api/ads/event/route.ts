import { z } from "zod";
import { recordAdEvent } from "@/server/ads";
import { deviceId } from "@/server/request";
import { errorResponse, json, limit, readJson } from "@/server/http";

export async function POST(req: Request) {
  try {
    await limit("ad-event", 120, 60_000);
    const b = z.object({ id: z.string().min(1).max(40), kind: z.enum(["view", "complete", "tap"]) }).parse(await readJson(req));
    await recordAdEvent(b.id, b.kind, await deviceId());
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
