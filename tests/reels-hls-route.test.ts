import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const exists = new Set<string>();
const updates: unknown[] = [];
vi.mock("@/server/r2", () => ({
  r2Configured: () => true,
  r2Exists: async (k: string) => exists.has(k),
  r2PresignPut: async (k: string) => `https://acc.r2.cloudflarestorage.com/numnum-reels/${k}?X-Amz-Signature=x`,
  r2PublicUrl: (k: string) => `https://v.oviff.com/${k}`,
  r2Put: async () => {},
}));
vi.mock("@/server/auth", () => ({
  getRestaurantContext: async () => ({ restaurant: { id: "rest1" }, staffRole: "OWNER", user: { id: "u1" } }),
  getCreatorActor: async () => null,
  canAccess: () => true,
}));
vi.mock("@/server/db", () => ({
  prisma: {
    mediaAsset: { findFirst: async ({ where }: { where: { id: string; restaurantId: string } }) => (where.id === "asset1" && where.restaurantId === "rest1" ? { id: "asset1" } : null) },
    reel: { updateMany: async (a: unknown) => void updates.push(a) },
  },
}));

const call = (qs: string, body?: unknown) => new NextRequest(`http://localhost/api/reels/hls?${qs}`, { method: "POST", body: body ? JSON.stringify(body) : undefined, headers: { "content-type": "application/json" } });

describe("/api/reels/hls", () => {
  beforeEach(() => {
    exists.clear();
    updates.length = 0;
  });

  it("gives one-time upload links for the reel's own package files only", async () => {
    const { POST } = await import("@/app/api/reels/hls/route");
    const res = await POST(call("assetId=asset1", { files: ["v480/init.mp4", "v480/s1.m4s", "v480/index.m3u8", "master.m3u8"] }));
    expect(res.status).toBe(200);
    const { urls } = await res.json();
    expect(Object.keys(urls).sort()).toEqual(["master.m3u8", "v480/index.m3u8", "v480/init.mp4", "v480/s1.m4s"]);
    expect(urls["master.m3u8"]).toContain("/hls/a-asset1/master.m3u8");
  });

  it("refuses other paths, missing master, and other restaurants' videos", async () => {
    const { POST } = await import("@/app/api/reels/hls/route");
    expect((await POST(call("assetId=asset1", { files: ["../x.mp4", "master.m3u8"] }))).status).toBe(400);
    expect((await POST(call("assetId=asset1", { files: ["v480/s1.m4s"] }))).status).toBe(400);
    expect((await POST(call("assetId=asset1", { files: ["v1080/s1.m4s", "master.m3u8"] }))).status).toBe(400);
    expect((await POST(call("assetId=someone-else", { files: ["master.m3u8"] }))).status).toBe(404);
  });

  it("points the reel at the package only once it's really on R2", async () => {
    const { POST } = await import("@/app/api/reels/hls/route");
    expect((await POST(call("assetId=asset1&done=1"))).status).toBe(409);
    expect(updates).toHaveLength(0);
    exists.add("hls/a-asset1/master.m3u8");
    expect((await POST(call("assetId=asset1&done=1"))).status).toBe(200);
    expect(updates).toEqual([{ where: { videoAssetId: "asset1" }, data: { mp4Url: "https://v.oviff.com/hls/a-asset1/master.m3u8" } }]);
  });
});

describe("feed address for a phone-made package", () => {
  it("plays it, with Stream as the backup", async () => {
    const { lightVideoUrl, backupVideoUrl } = await import("@/lib/light-videos");
    const stream = "https://customer-abc.cloudflarestream.com/ffffffffffffffffffffffffffffffff/manifest/video.m3u8";
    const pkg = "https://v.oviff.com/hls/a-cmxabc123/master.m3u8";
    expect(lightVideoUrl(stream, pkg)).toBe(pkg);
    expect(backupVideoUrl(stream, pkg)).toBe(stream);
    // Old leftover values in that field are ignored.
    expect(lightVideoUrl(stream, "/media/v/x.mp4")).toBe(stream);
  });
});
