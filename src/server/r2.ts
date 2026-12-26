import "server-only";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";

// Cloudflare R2: video storage served through Cloudflare's CDN at R2_PUBLIC_URL (v.oviff.com), so
// reels come from Cloudflare's Beirut location once watched, and never from numnum's own server.

const env = () => ({
  account: process.env.R2_ACCOUNT_ID ?? "",
  key: process.env.R2_ACCESS_KEY_ID ?? "",
  secret: process.env.R2_SECRET_ACCESS_KEY ?? "",
  bucket: process.env.R2_BUCKET ?? "",
  publicUrl: (process.env.R2_PUBLIC_URL ?? "").replace(/\/+$/, ""),
});

export const r2Configured = () => {
  const e = env();
  return !!(e.account && e.key && e.secret && e.bucket && e.publicUrl);
};

export const r2PublicUrl = (key: string) => `${env().publicUrl}/${key}`;

let client: AwsClient | null = null;
const aws = () => (client ??= new AwsClient({ accessKeyId: env().key, secretAccessKey: env().secret, service: "s3", region: "auto" }));
const objectUrl = (key: string) => `https://${env().account}.r2.cloudflarestorage.com/${env().bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;

const IMMUTABLE = "public, max-age=31536000, immutable";

/** A one-time link (valid for an hour) to upload one file straight to R2 from a phone. */
export async function r2PresignPut(key: string, expiresSec = 3600) {
  const url = new URL(objectUrl(key));
  url.searchParams.set("X-Amz-Expires", String(expiresSec));
  const signed = await aws().sign(url.href, { method: "PUT", aws: { signQuery: true } });
  return signed.url;
}

export async function r2Exists(key: string) {
  const res = await aws().fetch(objectUrl(key), { method: "HEAD" });
  return res.ok;
}

export async function r2Put(key: string, body: Uint8Array<ArrayBuffer>, contentType = "video/mp4") {
  const res = await aws().fetch(objectUrl(key), { method: "PUT", body, headers: { "content-type": contentType, "cache-control": IMMUTABLE } });
  if (!res.ok) throw new Error(`R2 PUT ${key}: ${res.status} ${(await res.text()).slice(0, 200)}`);
}

/** R2 key of a reel's light file: reels/<cloudflare uid>-720.mp4 or -480.mp4. */
export const reelKey = (uid: string, q: 720 | 480) => `reels/${uid}-${q}.mp4`;

/**
 * Copies the light files kept with the code (public/light/<uid>-v2.mp4 = 720p, <uid>-480.mp4) to R2,
 * once: files already there are skipped. Runs at server start; a failure only logs.
 */
export async function syncLightFilesToR2() {
  if (!r2Configured()) return;
  const dir = path.join(process.cwd(), "public", "light");
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  let copied = 0;
  for (const name of names) {
    const m = name.match(/^([a-f0-9]{32})-(v2|480)\.mp4$/);
    if (!m) continue;
    const key = reelKey(m[1], m[2] === "480" ? 480 : 720);
    try {
      if (await r2Exists(key)) continue;
      const buf = await readFile(path.join(dir, name));
      await r2Put(key, new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer));
      copied++;
    } catch (e) {
      console.error("[r2] copy failed", key, e instanceof Error ? e.message : e);
    }
  }
  if (copied) console.log(`[r2] copied ${copied} light reel files to R2`);
  await syncHlsToR2();
}

const HLS_TYPES: Record<string, string> = { ".m3u8": "application/vnd.apple.mpegurl", ".m4s": "video/iso.segment", ".mp4": "video/mp4" };

/** Adaptive-quality reels kept with the code (public/hls/<uid>/...) go to R2 under hls/<uid>/..., once. */
async function syncHlsToR2() {
  const root = path.join(process.cwd(), "public", "hls");
  let ids: string[] = [];
  try {
    ids = (await readdir(root)).filter((n) => /^[a-f0-9]{32}$/.test(n));
  } catch {
    return;
  }
  let copied = 0;
  for (const id of ids) {
    // The master playlist goes last: once it exists, the whole reel is there.
    const files = (await readdir(path.join(root, id), { recursive: true })).map(String).filter((f) => HLS_TYPES[path.extname(f)]);
    files.sort((a, b) => Number(a === "master.m3u8") - Number(b === "master.m3u8"));
    if (await r2Exists(`hls/${id}/master.m3u8`).catch(() => false)) continue;
    try {
      for (const f of files) {
        const buf = await readFile(path.join(root, id, f));
        await r2Put(`hls/${id}/${f.split(path.sep).join("/")}`, new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer), HLS_TYPES[path.extname(f)]);
      }
      copied++;
    } catch (e) {
      console.error("[r2] hls copy failed", id, e instanceof Error ? e.message : e);
    }
  }
  if (copied) console.log(`[r2] copied ${copied} adaptive reels to R2`);
}
