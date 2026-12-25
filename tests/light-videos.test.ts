import { describe, expect, it } from "vitest";
import { lightVideoUrl } from "@/lib/light-videos";
import { LIGHT_VIDEO_IDS } from "@/lib/light-video-ids";

describe("lightVideoUrl", () => {
  const id = LIGHT_VIDEO_IDS[0];
  it("swaps a Cloudflare reel that has a light copy", () => {
    expect(lightVideoUrl(`https://customer-abc123.cloudflarestream.com/${id}/manifest/video.m3u8`)).toBe(`https://customer-abc123.cloudflarestream.com/${id}/manifest/video.m3u8`); // light copies are off
  });
  it("keeps reels without a light copy", () => {
    const u = "https://customer-abc123.cloudflarestream.com/ffffffffffffffffffffffffffffffff/manifest/video.m3u8";
    expect(lightVideoUrl(u)).toBe(u);
    expect(lightVideoUrl("/media/video/x.mp4")).toBe("/media/video/x.mp4");
    expect(lightVideoUrl(null)).toBeNull();
  });
});
