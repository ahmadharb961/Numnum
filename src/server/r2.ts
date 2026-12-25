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
}
