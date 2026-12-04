import { describe, expect, it } from "vitest";
import { firstReelBootScript } from "@/lib/reel-warmup";
import { playableSrc } from "@/lib/video-src";
describe("first reel URL: the page's early <video> and the player load the same address", () => {
  const url = "https://customer-abc.cloudflarestream.com/uid123/manifest/video.m3u8";
  for (const d of [undefined, 0.4, 1.6, 3.25, 9, 40]) {
    it(`boot script and player agree at downlink ${d}`, () => {
      const script = firstReelBootScript({ videoUrl: url }, 0)!;
      let srcSet = "";
      const v: Record<string, unknown> = { canPlayType: () => "maybe", setAttribute() {}, addEventListener() {}, play: () => Promise.resolve(), style: {} };
      Object.defineProperty(v, "src", { set: (x: string) => (srcSet = x), get: () => srcSet });
      const g = { navigator: { connection: d ? { downlink: d } : undefined }, document: { createElement: () => v, body: { appendChild() {} } }, window: {} as Record<string, unknown> };
      new Function("navigator", "document", "window", script)(g.navigator, g.document, g.window);
      expect(srcSet).toBe(playableSrc(url, d ?? null));
    });
  }
  it("every phone gets the full playlist (all qualities), so a slow line can drop to 480p/360p/240p", () => {
    // A clientBandwidthHint playlist from Cloudflare lists only 720p: never add it.
    for (const d of [undefined, 0.4, 1.5, 9]) expect(playableSrc(url, d ?? null)).toBe(url);
  });
  it("on Android/Chrome (hls.js) the page fetches that same playlist right away", () => {
    const script = firstReelBootScript({ videoUrl: url }, 0)!;
    const fetched: string[] = [];
    const v = { canPlayType: () => "" };
    const g = { navigator: { connection: { downlink: 1.5 } }, document: { createElement: () => v, body: { appendChild() {} } }, window: {} as Record<string, unknown> };
    new Function("navigator", "document", "window", "fetch", script)(g.navigator, g.document, g.window, (u: string) => (fetched.push(u), Promise.resolve()));
    expect(fetched).toEqual([url]);
  });
});
