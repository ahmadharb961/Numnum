import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/server/db";
import { deviceId } from "@/server/request";
import { errorResponse, json, limit, readJson } from "@/server/http";

const ms = z.number().min(0).max(600_000);
const schema = z.object({
  reelId: z.string().max(40),
  readyAtSwipe: z.number().int().min(0).max(4),
  aheadAtSwipe: z.number().min(0).max(600),
  startMs: ms.nullable(),
  waitedMs: ms,
  freezes: z.number().int().min(0).max(1000),
  frozenMs: ms,
  watchedSec: z.number().min(0).max(3600),
  quality: z.number().int().min(0).max(4320),
  others: z.number().int().min(0).max(50),
  nativeHls: z.boolean(),
  engine: z.enum(["app", "web"]).optional(),
  conn: z.string().max(60).nullable(),
});

// Coming back to numnum from another app: the reel's state before and after (hls-video.tsx).
// Reels that stop on a real phone (reel-health.ts): the on-screen video's state and what happened.
const state = z.object({ paused: z.boolean(), rs: z.number().int().min(0).max(4), ns: z.number().int().min(0).max(3), err: z.number().int().min(0).max(9), t: z.number().min(0).max(36_000), ahead: z.number().min(0).max(600), src: z.enum(["mse", "file", "none"]), muted: z.boolean() });
const returnSchema = z.object({
  kind: z.enum(["return", "stuck"]),
  how: z.string().max(30),
  sinceReturnMs: ms.nullable(),
  playError: z.string().max(30),
  hidden: z.boolean(),
  video: state.nullable(),
  videos: z.number().int().min(0).max(50),
  reload: z.boolean().optional(),
});

// The app's native player: what's on screen where the reel picture should show (native-reels.ts).
const nativeSchema = z.object({ kind: z.literal("native"), diag: z.string().max(1800) });

/** How each reel played on a real phone (see reel-timing.ts). */
export async function POST(req: Request) {
  try {
    await limit("reel-timing", 120, 60_000);
    const body = await readJson(req, 2_000);
    const kind = String((body as { kind?: unknown })?.kind);
    const parsed = kind === "native" ? nativeSchema.safeParse(body) : ["return", "stuck"].includes(kind) ? returnSchema.safeParse(body) : schema.safeParse(body);
    if (!parsed.success) return json({ ok: false }, 400);
    const ua = (req.headers.get("user-agent") ?? "").slice(0, 160);
    await prisma.analyticsEvent.create({ data: { type: "reel_timing", deviceKey: await deviceId(), data: { ...parsed.data, ua } } });
    return json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

/** The last few hours of timings, without anything that identifies a person (phones get a short code). */
export async function GET(req: Request) {
  try {
    await limit("reel-timing-read", 30, 60_000);
    const hours = Math.min(48, Math.max(1, Number(new URL(req.url).searchParams.get("hours")) || 6));
    const rows = await prisma.analyticsEvent.findMany({
      where: { type: "reel_timing", createdAt: { gte: new Date(Date.now() - hours * 3_600_000) } },
      orderBy: { createdAt: "asc" },
      take: 1000,
      select: { createdAt: true, deviceKey: true, data: true },
    });
    const phone = (k: string | null) => (k ? createHash("sha256").update(k).digest("hex").slice(0, 6) : null);
    const platform = (ua: unknown) => (typeof ua !== "string" ? null : /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : "other");
    return json({
      rows: rows.map((r) => {
        const { ua, ...d } = (r.data ?? {}) as Record<string, unknown>;
        return { at: r.createdAt, phone: phone(r.deviceKey), platform: platform(ua), ...d };
      }),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
