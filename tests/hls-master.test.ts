import { describe, expect, it } from "vitest";
import { cautiousMaster } from "@/lib/hls-master";

describe("cautiousMaster", () => {
  it("declares 720p at 1.75x and leaves 480p/360p as they are", () => {
    const m = [
      "#EXTM3U",
      '#EXT-X-STREAM-INF:BANDWIDTH=950400,RESOLUTION=480x854,CODECS="avc1.64001f,mp4a.40.2"',
      "480/index.m3u8",
      '#EXT-X-STREAM-INF:BANDWIDTH=1830400,AVERAGE-BANDWIDTH=1600000,RESOLUTION=720x1280,CODECS="avc1.64001f,mp4a.40.2"',
      "720/index.m3u8",
      '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.64001f"',
      "land/index.m3u8",
    ].join("\n");
    const out = cautiousMaster(m).split("\n");
    expect(out[1]).toBe(m.split("\n")[1]);
    expect(out[3]).toContain("BANDWIDTH=3203200,AVERAGE-BANDWIDTH=2800000,RESOLUTION=720x1280");
    expect(out[5]).toContain("BANDWIDTH=3500000,RESOLUTION=1280x720");
    expect(out.filter((l) => !l.startsWith("#EXT-X-STREAM-INF"))).toEqual(m.split("\n").filter((l) => !l.startsWith("#EXT-X-STREAM-INF")));
  });
});
