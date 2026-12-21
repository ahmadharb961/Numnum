import { errorResponse, json, limit, readJson } from "@/server/http";
import { understandSearch } from "@/server/smart-search";

/** Voice search: a sentence in, Explore filters out. */
export async function POST(req: Request) {
  try {
    await limit("smart-search", 20, 60_000);
    await limit("smart-search-day", 200, 86_400_000);
    const body = await readJson<{ text?: unknown }>(req, 4_000);
    return json({ filters: await understandSearch(typeof body.text === "string" ? body.text : "") });
  } catch (e) {
    return errorResponse(e);
  }
}
