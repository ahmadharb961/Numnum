import { describe, expect, it } from "vitest";
import { reorderMaster } from "@/lib/hls-playlist";
import { playableSrc } from "@/lib/video-src";

const base = "https://customer-abc.cloudflarestream.com/0123456789abcdef0123456789abcdef/manifest/video.m3u8";
const heavy = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="original",DEFAULT=YES,AUTOSELECT=YES,URI="stream_audio.m3u8"
#EXT-X-STREAM-INF:RESOLUTION=480x852,CODECS="avc1.4d401f,mp4a.40.2",BANDWIDTH=2554070,AUDIO="group_audio"
stream_480.m3u8
#EXT-X-STREAM-INF:RESOLUTION=720x1280,CODECS="avc1.4d401f,mp4a.40.2",BANDWIDTH=3982756,AUDIO="group_audio"
stream_720.m3u8
#EXT-X-STREAM-INF:RESOLUTION=360x640,CODECS="avc1.4d401e,mp4a.40.2",BANDWIDTH=1648118,AUDIO="group_audio"
stream_360.m3u8
#EXT-X-STREAM-INF:RESOLUTION=240x426,CODECS="avc1.42c015,mp4a.40.2",BANDWIDTH=1017132,AUDIO="group_audio"
stream_240.m3u8
`;
const variants = (m: string) => m.split("\n").filter((l) => l.startsWith("#EXT-X-STREAM-INF")).map((l) => Number(l.match(/BANDWIDTH=(\d+)/)![1]));

describe("iPhone playlist: starts at a quality a normal connection carries", () => {
  it("a heavy reel starts at its lightest quality, then light to heavy", () => {
    expect(variants(reorderMaster(heavy, base))).toEqual([1017132, 1648118, 2554070, 3982756]);
  });
  it("a light reel starts at the best quality up to 0.9 Mbps", () => {
    const light = heavy.replace("2554070", "304439").replace("3982756", "414695").replace("1648118", "239737").replace("1017132", "215441");
    expect(variants(reorderMaster(light, base))).toEqual([414695, 215441, 239737, 304439]);
  });
  it("every address points to Cloudflare (absolute), audio included", () => {
    const out = reorderMaster(heavy, base);
    expect(out).toContain('URI="https://customer-abc.cloudflarestream.com/0123456789abcdef0123456789abcdef/manifest/stream_audio.m3u8"');
    expect(out.split("\n").filter((l) => l && !l.startsWith("#")).every((l) => l.startsWith("https://customer-abc.cloudflarestream.com/"))).toBe(true);
  });
  it("iPhones load it through numnum; other videos are unchanged", () => {
    expect(playableSrc(base)).toBe("/api/hls/0123456789abcdef0123456789abcdef?c=abc");
    expect(playableSrc("https://x.test/a.mp4")).toBe("https://x.test/a.mp4");
  });
});
