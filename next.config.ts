import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Page script files are named after their folders, e.g. "(customer)/item/[id]/page-….js". The brackets and
  // parentheses get re-encoded on the way through the host's CDN for some browsers, so the file isn't
  // found and opening a dish or restaurant falls back to a slow full reload. Plain names avoid that.
  webpack(config, { isServer, dev }) {
    if (!isServer && !dev) {
      const clean = (name: string) => name.replace(/[()[\]]/g, "_");
      const wrap = (f: unknown) =>
        typeof f === "string"
          ? (data: { chunk?: { name?: string | null } }) => {
              const n = data.chunk?.name;
              return n && /[()[\]]/.test(n) ? f.replace("[name]", clean(n)) : f;
            }
          : f;
      config.output.filename = wrap(config.output.filename);
      config.output.chunkFilename = wrap(config.output.chunkFilename);
    }
    return config;
  },
  poweredByHeader: false,
  // Titles and meta tags go in the page's <head> from the first byte, for every visitor. Next's
  // default streams them later, into the body, for browsers; React then sometimes finds the title
  // somewhere it didn't expect while taking over the page and throws away part of it (error #418).
  htmlLimitedBots: /.*/,
  serverExternalPackages: ["sharp", "@prisma/client"],
  experimental: {
    serverActions: { bodySizeLimit: "60mb" },
    // Shared hosting (Hostinger) caps threads per account: build with one worker.
    cpus: 1,
    workerThreads: false,
    // Keep visited screens in the browser for a minute, so going back to a tab is instant (like a
    // native app) instead of waiting for the server again. Pages still refresh after that.
    staleTimes: { dynamic: 60, static: 300 },
  },
  images: {
    remotePatterns: [{ protocol: "https", hostname: "res.cloudinary.com" }],
  },
  async headers() {
    // The app's own pictures (category tiles, icons, logos, illustrations) are kept on the phone for a
    // week, so a screen that shows them draws them at once instead of asking the server again each
    // time (they used to be sent as "don't keep": every visit to Restaurants re-checked each tile).
    const keep = [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }];
    return [
      ...["categories", "icons", "logo", "illustrations", "demo"].map((dir) => ({ source: `/${dir}/:path*`, headers: keep })),
      // Light reel test files: never change, so the CDN and phones keep them.
      { source: "/reeltest/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/light/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      {
        source: "/(.*)",
        headers: [
          // Browsers open numnum only over HTTPS for a year after a visit (no subdomains: only the site itself).
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=(self)" },
        ],
      },
    ];
  },
};

export default nextConfig;
