import { describe, expect, it } from "vitest";
import { reelBackupUrl, reelVideoUrl } from "@/lib/reel-video";

const stream = "https://customer-abc123.cloudflarestream.com/ffffffffffffffffffffffffffffffff/manifest/video.m3u8";

describe("reelVideoUrl / reelBackupUrl", () => {
  it("plays the R2 copy (phone-made or copied from Stream), with Stream as the backup", () => {
    for (const copy of ["https://v.oviff.com/hls/a-cmxabc123/master.m3u8", "https://v.oviff.com/hls/ffffffffffffffffffffffffffffffff/master.m3u8", "https://v.oviff.com/hls/ffffffffffffffffffffffffffffffff/m.m3u8"]) {
      expect(reelVideoUrl(stream, copy)).toBe(copy);
      expect(reelBackupUrl(stream, copy)).toBe(stream);
    }
  });

  it("plays Stream, with no backup, when the reel has no copy yet", () => {
    expect(reelVideoUrl(stream, null)).toBe(stream);
    expect(reelBackupUrl(stream, null)).toBeNull();
  });

  it("ignores old values left in mp4Url (dead Stream downloads, the old light files)", () => {
    for (const old of ["/media/v/cmxabc123.mp4", "https://customer-abc123.cloudflarestream.com/ffffffffffffffffffffffffffffffff/downloads/default.mp4", "/light/x-v2.mp4"]) {
      expect(reelVideoUrl(stream, old)).toBe(stream);
      expect(reelBackupUrl(stream, old)).toBeNull();
    }
  });

  it("leaves local videos and missing addresses alone", () => {
    expect(reelVideoUrl("/media/video/x.mp4", null)).toBe("/media/video/x.mp4");
    expect(reelVideoUrl(null, "https://v.oviff.com/hls/a-x/master.m3u8")).toBeNull();
    expect(reelBackupUrl(undefined)).toBeNull();
  });
});
