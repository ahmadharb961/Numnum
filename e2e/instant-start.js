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
  await new Promise((r) => setTimeout(r, 31_000)); // the feed's shared reel list refreshes every 30 s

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
  check(/\.mp4/.test(await source(p1)), "it plays from its single MP4 file", await source(p1));
  await p1.waitForFunction(async () => { try { return (await (await caches.open("nn-warm-v1")).keys()).length > 0; } catch { return false; } }, null, { timeout: 60000, polling: 1000 }).catch(() => {});
  const keptId = (await ctx.cookies()).find((c) => c.name === "nn_warm")?.value?.split(".")[0];
  check(!!keptId, "while watching, an upcoming reel is kept on the phone", keptId);
  await p1.close();

  const p2 = await ctx.newPage();
  p2.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const t0 = Date.now();
  await p2.goto("/", { waitUntil: "commit" });
  check(await playingNow(p2), `next open: the first reel plays (${Date.now() - t0} ms)`);
  const first = await p2.evaluate(() => window.__nnFirst?.id);
  check(first === keptId, "it's the reel kept on the phone", { first, keptId });
  check((await source(p2)).startsWith("blob:"), "played straight from the phone (no download)", await source(p2));
  await p2.waitForTimeout(1500);
  const after = (await ctx.cookies()).find((c) => c.name === "nn_warm")?.value || "";
  check(!after.split(".").includes(keptId), "once shown, it's dropped (the next open gets another one)", after);

  check(!errors.length, "no page errors", errors);
  for (const [id, mp4] of orig) await db.reel.update({ where: { id }, data: { mp4Url: mp4 } });
  await b.close();
  await db.$disconnect();
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
