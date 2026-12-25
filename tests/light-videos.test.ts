import { describe, expect, it } from "vitest";
import { backupVideoUrl, lightMp4Url, lightVideoUrl } from "@/lib/light-videos";
import { LIGHT_VIDEO_IDS } from "@/lib/light-video-ids";
import { HLS_VIDEO_IDS } from "@/lib/hls-video-ids";

const stream = (id: string) => `https://customer-abc123.cloudflarestream.com/${id}/manifest/video.m3u8`;

describe("lightVideoUrl", () => {
  const id = HLS_VIDEO_IDS[0];
  it("plays a reel with an adaptive copy from R2, with the light MP4 as backup", () => {
    expect(lightVideoUrl(stream(id))).toMatch(new RegExp(`^https://[^/]+/hls/${id}/master\\.m3u8$`));
    expect(backupVideoUrl(stream(id))).toBe(`/light/${id}-v2.mp4`);
  });
  it("every adaptive reel also has a light MP4 backup", () => {
    const light = new Set<string>(LIGHT_VIDEO_IDS);
    expect(HLS_VIDEO_IDS.filter((x) => !light.has(x))).toEqual([]);
  });
  it("keeps reels without copies", () => {
    const u = stream("ffffffffffffffffffffffffffffffff");
    expect(lightVideoUrl(u)).toBe(u);
    expect(backupVideoUrl(u)).toBeNull();
    expect(lightVideoUrl("/media/video/x.mp4")).toBe("/media/video/x.mp4");
    expect(lightVideoUrl(null)).toBeNull();
    expect(lightMp4Url(stream(LIGHT_VIDEO_IDS[0]))).toBe(`/light/${LIGHT_VIDEO_IDS[0]}-v2.mp4`);
  });
});
