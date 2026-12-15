import "server-only";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

// Fetches a web page that a user typed in, without letting it reach numnum's own server or network:
// only http(s) on the standard ports, and the address is checked at the moment of connecting (so a
// name that resolves to a private address, or a redirect to one, is refused). Size and time capped.

export class SafeFetchError extends Error {
  /** The site's HTTP status, when it answered with an error. */
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

const blocked = new net.BlockList();
for (const [addr, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(addr, bits, "ipv4");
for (const [addr, bits] of [["::", 127], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) blocked.addSubnet(addr, bits, "ipv6");

/** True only for addresses on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (!family) return false;
  const mapped = family === 6 && /^::ffff:/i.test(ip) ? ip.slice(7) : null;
  if (mapped && net.isIPv4(mapped)) return !blocked.check(mapped, "ipv4");
  return !blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

const safeLookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err, "", 0);
    const list = (Array.isArray(addrs) ? addrs : []) as dns.LookupAddress[];
    const ok = list.find((a) => isPublicAddress(a.address));
    if (!ok || list.some((a) => !isPublicAddress(a.address))) return cb(new SafeFetchError("This link points to a private address"), "", 0);
    if ((opts as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, [ok]);
    cb(null, ok.address, ok.family);
  });
};

export type FetchedPage = { url: string; contentType: string; body: Buffer };

function getOnce(url: URL, maxBytes: number, timeoutMs: number): Promise<{ status: number; location?: string; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.get(
      url,
      { lookup: safeLookup, timeout: timeoutMs, headers: { "user-agent": "Mozilla/5.0 (compatible; numnum-menu-import/1.0; +https://numnum.me)", accept: "text/html,application/json,application/pdf,image/*;q=0.9,*/*;q=0.5" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, location: res.headers.location, contentType: "", body: Buffer.alloc(0) });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            reject(new SafeFetchError("This page is too large to read"));
          } else chunks.push(c);
        });
        res.on("end", () => resolve({ status, contentType: String(res.headers["content-type"] || "").toLowerCase(), body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new SafeFetchError("This page took too long to answer")));
    req.on("error", reject);
  });
}

export async function safeFetch(link: string, { maxBytes = 20 * 1024 * 1024, timeoutMs = 15_000 } = {}): Promise<FetchedPage> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new SafeFetchError("This isn't a valid link");
  }
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || (url.port && url.port !== "80" && url.port !== "443")) throw new SafeFetchError("This link can't be opened");
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, "")) && !isPublicAddress(url.hostname.replace(/^\[|\]$/g, ""))) throw new SafeFetchError("This link points to a private address");
    let res;
    try {
      res = await getOnce(url, maxBytes, timeoutMs);
    } catch (e) {
      if (e instanceof SafeFetchError) throw e;
      throw new SafeFetchError("This link couldn't be opened. Check it and try again.");
    }
    if (res.location) {
      url = new URL(res.location, url);
      continue;
    }
    if (res.status !== 200) throw new SafeFetchError("This link couldn't be opened. Check it and try again.", res.status);
    return { url: url.href, contentType: res.contentType, body: res.body };
  }
  throw new SafeFetchError("This link redirects too many times");
}
