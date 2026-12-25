import type { Readable } from "node:stream";
import { prisma } from "@/server/db";
import { getBlob, lightVideoRange, lightVideoSize, statLocal, streamLocal } from "@/server/storage";

export const runtime = "nodejs";

const TYPES: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", mp4: "video/mp4", webm: "video/webm" };
const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * /media/i/<assetId>.webp and /media/i/<assetId>_t.webp → images stored in the database.
 * Anything else → local video files (only used when Cloudflare Stream isn't configured),
 * with HTTP Range support (required for iOS Safari).
 */
/**
 * Node file stream → web stream that stops cleanly when the viewer leaves mid-download (swipes away,
 * closes the app). Node's built-in conversion keeps pushing into the closed response there, which
 * throws an uncaught "Controller is already closed" in the server.
 */
function webStream(node: Readable): ReadableStream<Uint8Array> {
  let done = false;
  const finish = () => {
    done = true;
    node.destroy();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      node.on("data", (chunk: Buffer) => {
        if (done) return;
        try {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        } catch {
          return finish(); // the response was closed
        }
        if ((controller.desiredSize ?? 1) <= 0) node.pause();
      });
      node.once("end", () => {
        if (done) return;
        done = true;
        try {
          controller.close();
        } catch {}
      });
      node.once("error", (e) => {
        if (done) return;
        done = true;
        try {
          controller.error(e);
        } catch {}
      });
    },
    pull() {
      node.resume();
    },
    cancel() {
      finish();
    },
  });
}

export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const parts = (await params).key;
  if (parts[0] === "i" && parts.length === 2) {
    const m = parts[1].match(/^([a-z0-9]{20,40})(_t)?\.webp$/);
    if (!m) return new Response("Not found", { status: 404 });
    const asset = await prisma.mediaAsset.findUnique({ where: { id: m[1] }, select: { isPrivate: true } });
    if (!asset || asset.isPrivate) return new Response("Not found", { status: 404 });
    const data = await getBlob(m[1], m[2] ? "thumb" : "main");
    if (!data) return new Response("Not found", { status: 404 });
    if (req.headers.get("if-none-match") === `"${parts[1]}"`) return new Response(null, { status: 304, headers: { etag: `"${parts[1]}"`, "cache-control": IMMUTABLE } });
    return new Response(new Uint8Array(data), { headers: { "content-type": "image/webp", "content-length": String(data.byteLength), "cache-control": IMMUTABLE, etag: `"${parts[1]}"`, "x-content-type-options": "nosniff" } });
  }

  // Light reel MP4s made on the uploader's phone (stored in the database), with Range support.
  if (parts[0] === "v" && parts.length === 2) {
    const m = parts[1].match(/^([a-z0-9]{20,40})\.mp4$/);
    if (!m) return new Response("Not found", { status: 404 });
    const size = await lightVideoSize(m[1]);
    if (!size) return new Response("Not found", { status: 404 });
    const base = { "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": IMMUTABLE, etag: `"${parts[1]}"`, "x-content-type-options": "nosniff" };
    const r = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
    let start = 0;
    let end = size - 1;
    if (r) {
      if (r[1] === "" && r[2] !== "") start = Math.max(0, size - Number(r[2]));
      else {
        start = Number(r[1] || 0);
        if (r[2] !== "") end = Math.min(size - 1, Number(r[2]));
      }
      if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
    }
    const data = await lightVideoRange(m[1], start, end);
    if (!data) return new Response("Not found", { status: 404 });
    return new Response(new Uint8Array(data), {
      status: r ? 206 : 200,
      headers: { ...base, "content-length": String(data.byteLength), ...(r ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) },
    });
  }

  const key = parts.join("/");
  if (key.includes("..") || key.includes("/raw/")) return new Response("Not found", { status: 404 });
  let size: number;
  try {
    size = (await statLocal(key, false)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const type = TYPES[key.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";
  const base = { "content-type": type, "accept-ranges": "bytes", "cache-control": IMMUTABLE, "x-content-type-options": "nosniff" };
  const range = req.headers.get("range");
  if (range) {
    const mm = range.match(/bytes=(\d*)-(\d*)/);
    if (!mm) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    let start = mm[1] ? Number(mm[1]) : NaN;
    let end = mm[2] ? Number(mm[2]) : NaN;
    if (Number.isNaN(start)) {
      start = Math.max(0, size - end);
      end = size - 1;
    } else if (Number.isNaN(end) || end >= size) end = size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(webStream(streamLocal(key, false, { start, end })), { status: 206, headers: { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(webStream(streamLocal(key, false)), { headers: { ...base, "content-length": String(size) } });
}
