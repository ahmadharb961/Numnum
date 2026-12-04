/** The best quality a normal connection carries, listed first: iPhones start with it. */
const START_MAX_BPS = 900_000;

/**
 * Cloudflare's master playlist, reordered for iPhones (they start with the first quality listed):
 * the best one up to START_MAX_BPS first (else the lightest), then the rest from light to heavy.
 * Every address is made absolute (pointing to Cloudflare, as before).
 */
export function reorderMaster(master: string, base: string): string {
  const abs = (u: string) => new URL(u, base).href;
  const lines = master.split(/\r?\n/);
  const head: string[] = [];
  const variants: { inf: string; uri: string; bw: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (l.startsWith("#EXT-X-STREAM-INF")) {
      const uri = (lines[++i] || "").trim();
      const bw = Number(l.match(/[:,]BANDWIDTH=(\d+)/)?.[1] || 0);
      variants.push({ inf: l.replace(/URI="([^"]+)"/g, (_m, u) => `URI="${abs(u)}"`), uri: abs(uri), bw });
    } else if (l.startsWith("#")) {
      head.push(l.replace(/URI="([^"]+)"/g, (_m, u) => `URI="${abs(u)}"`));
    } else head.push(abs(l));
  }
  if (!variants.length) return master;
  const asc = [...variants].sort((a, b) => a.bw - b.bw);
  const start = [...asc].reverse().find((v) => v.bw <= START_MAX_BPS) ?? asc[0];
  const ordered = [start, ...asc.filter((v) => v !== start)];
  return [...head, ...ordered.flatMap((v) => [v.inf, v.uri])].join("\n") + "\n";
}

