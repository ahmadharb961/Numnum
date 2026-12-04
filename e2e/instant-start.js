// Instant start, as TikTok/Instagram: the first reel plays from its single MP4 file right away, and
// while the person watches, an upcoming reel is kept on the phone; the next time the app opens, the
// feed starts with that reel and plays it straight from the phone (no download). Once shown, it's
// dropped so the next open gets another one.
//   BASE_URL=http://localhost:3000 node e2e/instant-start.js
const { chromium, devices } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const BASE = process.env.BASE_URL || "http://localhost:3000";
let fails = 0;
const check = (c, m, x) => { console.log(`${c ? "✓" : "✗"} ${m}${c ? "" : " — got: " + String(JSON.stringify(x)).slice(0, 300)}`); if (!c) fails++; };

(async () => {
  const db = new PrismaClient();
  // The demo reels' own MP4 files stand in for Cloudflare's single-file copies.
  const reels = await db.reel.findMany({ where: { status: "READY", visibility: "PUBLISHED" }, select: { id: true, videoUrl: true, mp4Url: true } });
  const orig = new Map(reels.map((r) => [r.id, r.mp4Url]));
  for (const r of reels) if (r.videoUrl && /\.mp4$/.test(r.videoUrl)) await db.reel.update({ where: { id: r.id }, data: { mp4Url: r.videoUrl } });
  // The feed's shared reel list refreshes every 30 s (the first request after that gets the old
  // copy and starts the refresh): wait, ask once, then give the refresh a moment.
  await new Promise((r) => setTimeout(r, 31_000));
  await fetch(`${BASE}/api/feed?cursor=0`).catch(() => {});
  await new Promise((r) => setTimeout(r, 3000));

  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices["Pixel 7"], baseURL: BASE });
  await ctx.addCookies([{ name: "nn_lang", value: "en", url: BASE }]);
  const errors = [];
  const playingNow = (p) =>
    p.waitForFunction(() => [...document.querySelectorAll("video")].some((v) => !v.paused && v.currentTime > 0.15), null, { timeout: 30000, polling: 50 }).then(() => true, () => false);
  const source = (p) => p.evaluate(() => [...document.querySelectorAll("video")].find((v) => !v.paused && v.currentTime > 0.15)?.currentSrc || "");

  const p1 = await ctx.newPage();
  p1.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await p1.goto("/", { waitUntil: "load" });
  check(await playingNow(p1), "first open: the first reel plays");
  // A brand-new phone streams it (adaptive quality); the full-quality MP4 is only for kept reels.
  check(!(await source(p1)).startsWith("blob:"), "a brand-new phone streams it (nothing kept yet)", await source(p1));
  // Kept after ~8 s of watching: check every second, up to a minute.
  for (let i = 0; i < 60; i++) {
    if ((await ctx.cookies()).some((c) => c.name === "nn_warm" && c.value)) break;
    await p1.waitForTimeout(1000);
  }
  const keptIds = ((await ctx.cookies()).find((c) => c.name === "nn_warm")?.value || "").split(".").filter(Boolean);
  check(keptIds.length > 0, `while watching, upcoming reels are kept on the phone (${keptIds.length})`, keptIds);
  await p1.close();

  const p2 = await ctx.newPage();
  p2.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const t0 = Date.now();
  await p2.goto("/", { waitUntil: "commit" });
  check(await playingNow(p2), `next open: the first reel plays (${Date.now() - t0} ms)`);
  const first = await p2.evaluate(() => window.__nnFirst?.id);
  check(keptIds.includes(first), "it's one of the reels kept on the phone", { first, keptIds });
  check((await source(p2)).startsWith("blob:"), "played straight from the phone (no download)", await source(p2));
  await p2.waitForTimeout(1500);
  const after = (await ctx.cookies()).find((c) => c.name === "nn_warm")?.value || "";
  check(!after.split(".").includes(first), "once shown, it's dropped (the next open gets another one)", after);

  check(!errors.length, "no page errors", errors);
  for (const [id, mp4] of orig) await db.reel.update({ where: { id }, data: { mp4Url: mp4 } });
  await b.close();
  await db.$disconnect();
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
