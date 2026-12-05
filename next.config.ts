import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Titles and meta tags go in the page's <head> from the first byte, for every visitor. Next's
  // default streams them later, into the body, for browsers; React then sometimes finds the title
  // somewhere it didn't expect while taking over the page and throws away part of it (error #418).
  htmlLimitedBots: /.*/,
  serverExternalPackages: ["sharp", "@prisma/client"],
  // The WebAssembly ffmpeg the reel compression job runs is reached by file path, not imported, so
  // hosts that copy only the files the app uses (Hostinger) left it out: include it explicitly.
  outputFileTracingIncludes: { "/**": ["./node_modules/@ffmpeg/core-st/dist/**"] },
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
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
