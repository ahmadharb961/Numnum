import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Records what would be uploaded to R2 instead of uploading it.
const puts = new Map<string, { body: Uint8Array; type: string }>();
vi.mock("@/server/r2", () => ({
  r2Configured: () => true,
  r2Exists: async () => false,
  r2PublicUrl: (k: string) => `https://v.oviff.com/${k}`,
  r2Put: async (key: string, body: Uint8Array, type: string) => void puts.set(key, { body, type }),
}));
vi.mock("@/server/db", () => ({ prisma: {} }));

const FIX = path.join(__dirname, "fixtures", "stream");
const UID = "49c0e07f574c44b3bd83f4c85c2372bd";
const MASTER = `https://customer-ym5yex51iglwmsr5.cloudflarestream.com/${UID}/manifest/video.m3u8`;

describe("copyStreamToR2 (real Stream playlists of a live reel)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("copies every quality up to 720p and the sound, with playlists pointing at the copies", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const u = new URL(input);
      fetched.push(u.pathname);
      const name = u.pathname.split("/").pop()!;
      if (name.endsWith(".m3u8")) return new Response(readFileSync(path.join(FIX, name === "video.m3u8" ? "master.m3u8" : name), "utf8"));
      return new Response(new Uint8Array([1, 2, 3]));
    });
    const { copyStreamToR2 } = await import("@/server/hls-copy");
    expect(await copyStreamToR2(MASTER)).toBe(`https://v.oviff.com/hls/${UID}/master.m3u8`);

    const master = new TextDecoder().decode(puts.get(`hls/${UID}/master.m3u8`)!.body);
    // 240p, 360p, 480p and 720p kept (Stream makes nothing larger for this reel), plus the sound.
    expect(master.match(/^v\d+\/index\.m3u8$/gm)!.sort()).toEqual(["v240/index.m3u8", "v360/index.m3u8", "v480/index.m3u8", "v720/index.m3u8"]);
    expect(master).toContain('URI="a0/index.m3u8"');
    expect(master).not.toMatch(/stream_t|SCORE=/);

    for (const dir of ["a0", "v240", "v360", "v480", "v720"]) {
      const pl = new TextDecoder().decode(puts.get(`hls/${UID}/${dir}/index.m3u8`)!.body);
      expect(pl).toContain('#EXT-X-MAP:URI="init.mp4"');
      const segs = pl.match(/^s\d+\.m4s$/gm)!;
      expect(segs.length).toBe((pl.match(/^#EXTINF/gm) ?? []).length);
      expect(pl).not.toMatch(/cloudflarestream|\?p=/);
      // Every piece the playlist names was uploaded, with the right type.
      expect(puts.get(`hls/${UID}/${dir}/init.mp4`)?.type).toBe("video/mp4");
      for (const s of segs) expect(puts.get(`hls/${UID}/${dir}/${s}`)?.type).toBe("video/iso.segment");
      expect(puts.get(`hls/${UID}/${dir}/index.m3u8`)?.type).toBe("application/vnd.apple.mpegurl");
    }
    // The main playlist is uploaded last, so it never points at pieces that aren't there yet.
    expect([...puts.keys()].pop()).toBe(`hls/${UID}/master.m3u8`);
    // Pieces were fetched from Stream at the addresses its playlists give (relative to them).
    expect(fetched.some((p) => p.startsWith(`/${UID}/video/`))).toBe(true);
  });
});
