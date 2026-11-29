import { recordWatch } from "@/server/watch";
import { errorResponse, json, limit, readJson } from "@/server/http";

// The app's watch-time reports (sent in batches; also by sendBeacon when the app goes to the background).
export async function POST(req: Request) {
  try {
    await limit("watch", 60, 60_000);
    return json(await recordWatch(await readJson(req, 8000)));
  } catch (e) {
    return errorResponse(e);
  }
}
