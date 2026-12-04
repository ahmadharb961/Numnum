import { describe, expect, it } from "vitest";
import { firstReelBootScript, startFromFile } from "@/lib/reel-warmup";
import { playableSrc } from "@/lib/video-src";
describe("first reel URL: the page's early <video> and the player load the same address", () => {
  const url = "https://customer-abc.cloudflarestream.com/uid123/manifest/video.m3u8";
  for (const d of [undefined, 0.4, 1.6, 3.25, 9, 40]) {
    it(`boot script and player agree at downlink ${d}`, () => {
      const script = firstReelBootScript({ videoUrl: url }, 0)!;
      let srcSet = "";
      const v: Record<string, unknown> = { canPlayType: () => "maybe", setAttribute() {}, getAttribute: (k: string) => (k === "src" ? srcSet || null : null), addEventListener() {}, play: () => Promise.resolve(), style: {} };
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

describe("the first reel plays from one file when it has one", () => {
  const hls = "https://customer-abc.cloudflarestream.com/uid123/manifest/video.m3u8";
  const mp4 = "https://customer-abc.cloudflarestream.com/uid123/downloads/default.mp4";
  const run = (first: Parameters<typeof firstReelBootScript>[0], canHls: boolean) => {
    let srcSet = "";
    const fetched: string[] = [];
    const v: Record<string, unknown> = { canPlayType: () => (canHls ? "maybe" : ""), setAttribute() {}, getAttribute: (k: string) => (k === "src" ? srcSet || null : null), addEventListener() {}, play: () => Promise.resolve(), style: {} };
    Object.defineProperty(v, "src", { set: (x: string) => (srcSet = x), get: () => srcSet });
    const g = { navigator: {}, document: { createElement: () => v, body: { appendChild() {} } }, window: {} as Record<string, unknown> };
    new Function("navigator", "document", "window", "fetch", firstReelBootScript(first, 0))(g.navigator, g.document, g.window, (u: string) => (fetched.push(u), Promise.resolve()));
    return { srcSet, fetched };
  };
  it("Android/Chrome and iPhone both start the MP4 right away", () => {
    expect(run({ videoUrl: hls, mp4Url: mp4, id: "r1" }, false).srcSet).toBe(mp4);
    expect(run({ videoUrl: hls, mp4Url: mp4, id: "r1" }, true).srcSet).toBe(mp4);
  });
  it("the feed then uses that same MP4 for the first reel (so it adopts the page's video)", () => {
    const list = startFromFile([{ id: "r1", videoUrl: hls, mp4Url: mp4 }, { id: "r2", videoUrl: hls, mp4Url: mp4 }], 0);
    expect(list[0].videoUrl).toBe(mp4);
    expect(list[1].videoUrl).toBe(hls); // the others stay on HLS (quality adapts)
  });
  it("without an MP4, nothing changes", () => {
    expect(run({ videoUrl: hls, id: "r1" }, false).fetched).toEqual([hls]);
    expect(startFromFile([{ id: "r1", videoUrl: hls, mp4Url: null }], 0)[0].videoUrl).toBe(hls);
  });
});
