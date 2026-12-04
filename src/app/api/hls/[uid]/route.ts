// A reel's HLS playlist as iPhones should get it. iPhones (native HLS) always start a video with
// the first quality listed, and for camera-quality uploads Cloudflare lists a 2.5–4 Mbps one first:
// on ordinary Wi-Fi the reel then spins before it plays. Here the list starts with the best quality
// a normal connection carries (≤ 0.9 Mbps, else the lightest), then the rest from light to heavy,
// so the iPhone starts at once and steps up by itself. Every address points to Cloudflare as before.
import { reorderMaster } from "@/lib/hls-playlist";

export const dynamic = "force-dynamic";

const KEEP_MS = 10 * 60_000;
const store = globalThis as typeof globalThis & { __nnHls?: Map<string, { at: number; body: string }> };

export async function GET(req: Request, { params }: { params: Promise<{ uid: string }> }) {
  const { uid } = await params;
  const code = new URL(req.url).searchParams.get("c") || "";
  if (!/^[a-f0-9]{32}$/i.test(uid) || !/^[a-z0-9]{4,40}$/i.test(code)) return new Response("Not found", { status: 404 });
  const src = `https://customer-${code}.cloudflarestream.com/${uid}/manifest/video.m3u8`;
  const cache = (store.__nnHls ??= new Map());
  let hit = cache.get(src);
  if (!hit || Date.now() - hit.at > KEEP_MS) {
    const res = await fetch(src, { cache: "no-store" }).catch(() => null);
    // If anything goes wrong, the iPhone simply gets Cloudflare's own playlist.
    if (!res?.ok) return Response.redirect(src, 302);
    hit = { at: Date.now(), body: reorderMaster(await res.text(), src) };
    if (cache.size > 2000) cache.clear();
    cache.set(src, hit);
  }
  return new Response(hit.body, {
    headers: { "content-type": "application/vnd.apple.mpegurl", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
  });
}
