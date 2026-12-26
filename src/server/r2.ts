import "server-only";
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
