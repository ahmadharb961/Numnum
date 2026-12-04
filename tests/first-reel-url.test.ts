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

describe("the first reel: from the phone when kept there, otherwise streamed at a light start", () => {
  const hls = "https://customer-abc.cloudflarestream.com/0123456789abcdef0123456789abcdef/manifest/video.m3u8";
  const mp4 = "https://customer-abc.cloudflarestream.com/0123456789abcdef0123456789abcdef/downloads/default.mp4";
  const run = (first: Parameters<typeof firstReelBootScript>[0], canHls: boolean, saved = false) => {
    let srcSet = "";
    const fetched: string[] = [];
    const v: Record<string, unknown> = { canPlayType: () => (canHls ? "maybe" : ""), setAttribute() {}, getAttribute: (k: string) => (k === "src" ? srcSet || null : null), addEventListener() {}, play: () => Promise.resolve(), style: {} };
    Object.defineProperty(v, "src", { set: (x: string) => (srcSet = x), get: () => srcSet });
    const g = { navigator: {}, document: { createElement: () => v, body: { appendChild() {} } }, window: {} as Record<string, unknown> };
    new Function("navigator", "document", "window", "fetch", firstReelBootScript(first, 0, { saved }))(g.navigator, g.document, g.window, (u: string) => (fetched.push(u), Promise.resolve()));
    return { srcSet, fetched };
  };
  it("not kept on the phone: iPhone streams numnum's light-start playlist, Android fetches Cloudflare's", () => {
    expect(run({ videoUrl: hls, mp4Url: mp4, id: "r1" }, true).srcSet).toBe("/api/hls/0123456789abcdef0123456789abcdef?c=abc");
    expect(run({ videoUrl: hls, mp4Url: mp4, id: "r1" }, false).fetched).toEqual([hls]);
    // The full-quality MP4 is never streamed (too heavy for camera-quality uploads on a slow line).
    expect(startFromFile([{ id: "r1", videoUrl: hls, mp4Url: mp4 }], 0)[0].videoUrl).toBe(hls);
  });
  it("kept on the phone: the feed uses that MP4 (played from the phone), the others stay streamed", () => {
    const list = startFromFile([{ id: "r1", videoUrl: hls, mp4Url: mp4 }, { id: "r2", videoUrl: hls, mp4Url: mp4 }], 0, true);
    expect(list[0].videoUrl).toBe(mp4);
    expect(list[1].videoUrl).toBe(hls);
  });
});
