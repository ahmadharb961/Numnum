import "server-only";
import { promises as fs, createReadStream } from "node:fs";
import path from "node:path";
import { prisma } from "./db";

// Storage:
//  - Images and private documents (receipts, verification files) are stored as
//    bytes in Postgres (media_blobs). Works on any host, nothing to mount.
//    Public images are served from /media/i/<assetId>.webp with immutable
//    cache headers, so Cloudflare / the browser cache them after the first hit.
//  - Videos go to Cloudflare Stream when configured (see stream.ts). Without
//    Stream (local development or a VPS with ffmpeg), raw uploads and the
//    transcoded MP4s live on disk under STORAGE_DIR.

export const STORAGE_DIR = path.resolve(process.env.STORAGE_DIR || "./storage");

export async function putBlob(assetId: string, variant: "main" | "thumb", data: Buffer) {
  await prisma.mediaBlob.upsert({
    where: { assetId_variant: { assetId, variant } },
    create: { assetId, variant, data: new Uint8Array(data) },
    update: { data: new Uint8Array(data) },
  });
}

export async function getBlob(assetId: string, variant: "main" | "thumb") {
  const b = await prisma.mediaBlob.findUnique({ where: { assetId_variant: { assetId, variant } }, select: { data: true } });
  return b ? Buffer.from(b.data) : null;
}

// ───── light reel MP4s (made on the uploader's phone, stored like images) ─────

export async function putLightVideo(assetId: string, data: Buffer) {
  await prisma.mediaBlob.upsert({
    where: { assetId_variant: { assetId, variant: "light" } },
    create: { assetId, variant: "light", data: new Uint8Array(data) },
    update: { data: new Uint8Array(data) },
  });
}

export async function hasLightVideo(assetId: string) {
  return !!(await prisma.mediaBlob.findUnique({ where: { assetId_variant: { assetId, variant: "light" } }, select: { id: true } }));
}

export async function lightVideoSize(assetId: string): Promise<number | null> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`SELECT octet_length(data)::int AS n FROM media_blobs WHERE "assetId" = ${assetId} AND variant = 'light'`;
  return rows[0]?.n ?? null;
}

/** Bytes start..end (inclusive) of a light reel, read straight from the database. */
export async function lightVideoRange(assetId: string, start: number, end: number): Promise<Buffer | null> {
  const rows = await prisma.$queryRaw<{ d: Uint8Array }[]>`SELECT substring(data FROM ${start + 1}::int FOR ${end - start + 1}::int) AS d FROM media_blobs WHERE "assetId" = ${assetId} AND variant = 'light'`;
  return rows[0] ? Buffer.from(rows[0].d) : null;
}

export const lightVideoUrlFor = (assetId: string) => `/media/v/${assetId}.mp4`;

export function publicImageUrl(assetId: string, variant: "main" | "thumb") {
  return `/media/i/${assetId}${variant === "thumb" ? "_t" : ""}.webp`;
}

// ───── local disk (videos without Stream) ─────

function safeKey(key: string) {
  const normalized = path.posix.normalize(key).replace(/^\/+/, "");
  if (normalized.startsWith("..") || normalized.includes("\0")) throw new Error("Invalid storage key");
  return normalized;
}

export function localPath(key: string, isPrivate: boolean) {
  return path.join(STORAGE_DIR, isPrivate ? "private" : "public", safeKey(key));
}

export async function putLocal(key: string, data: Buffer, isPrivate: boolean): Promise<string> {
  const p = localPath(key, isPrivate);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, data);
  return isPrivate ? "" : `/media/${safeKey(key)}`;
}

export async function moveLocal(srcFile: string, key: string, isPrivate: boolean): Promise<string> {
  const p = localPath(key, isPrivate);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.rename(srcFile, p).catch(async () => {
    await fs.copyFile(srcFile, p);
    await fs.unlink(srcFile);
  });
  return isPrivate ? "" : `/media/${safeKey(key)}`;
}

export async function statLocal(key: string, isPrivate: boolean) {
  return fs.stat(localPath(key, isPrivate));
}

export function streamLocal(key: string, isPrivate: boolean, range?: { start: number; end: number }) {
  return createReadStream(localPath(key, isPrivate), range);
}
