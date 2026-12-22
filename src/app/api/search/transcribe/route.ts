import { errorResponse, json, limit } from "@/server/http";
import { lastSpeechError, transcribe } from "@/server/smart-search";

/** Voice search on phones without browser speech recognition: a short recording in, its text out. */
export async function POST(req: Request) {
  try {
    await limit("transcribe", 20, 60_000);
    await limit("transcribe-day", 200, 86_400_000);
    if (Number(req.headers.get("content-length") ?? 0) > 2_000_000) return json({ error: "That was too long. Keep it short." }, 413);
    return json({ text: await transcribe(await req.arrayBuffer()) });
  } catch (e) {
    const res = await errorResponse(e);
    // Which status Cloudflare answered (no secrets), so a broken setup can be diagnosed from outside.
    if (lastSpeechError) res.headers.set("x-speech-status", lastSpeechError);
    return res;
  }
}
