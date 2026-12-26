// Main HLS playlists for reels, written so phones pick 720p only on a line that can hold it.
//
// Phones choose the quality from the bandwidth each one declares. Declared as measured, iPhones
// jumped to 720p on a shaky Lebanese Wi-Fi and then froze (9.6 s on one reel, Dec 26). 720p is
// therefore declared at 1.75× its real rate: it's used from about 3 Mbps up, and below that the
// phone stays on 480p, which looks almost the same on a phone screen and keeps playing.

const CAUTION_720 = 1.75;

/** The same playlist with 720p (and larger) declared at 1.75× its bandwidth. */
export function cautiousMaster(master: string): string {
  return master
    .split("\n")
    .map((line) => {
      if (!line.startsWith("#EXT-X-STREAM-INF:")) return line;
      const res = line.match(/RESOLUTION=(\d+)x(\d+)/);
      if (!res || Math.min(Number(res[1]), Number(res[2])) < 720) return line;
      return line.replace(/\b(AVERAGE-BANDWIDTH|BANDWIDTH)=(\d+)/g, (_m, k: string, n: string) => `${k}=${Math.round(Number(n) * CAUTION_720)}`);
    })
    .join("\n");
}
