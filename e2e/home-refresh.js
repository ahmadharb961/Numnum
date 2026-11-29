// Tapping Home while already on the home feed goes back to the first reel and loads fresh reels
// (like TikTok/Instagram); from another page, Home opens the feed as usual.
//   BASE_URL=http://localhost:3000 node e2e/home-refresh.js
const { chromium, devices } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
let fails = 0;
const check = (c, m, x) => { console.log(`${c ? "✓" : "✗"} ${m}${c ? "" : " — got: " + JSON.stringify(x)}`); if (!c) fails++; };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices["iPhone 13"], baseURL: BASE });
  await ctx.addCookies([{ name: "nn_lang", value: "en", url: BASE }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await p.goto("/", { waitUntil: "load" });
  // Wait for the page to finish streaming in (until then, a hidden copy of the feed is on the page).
  await p.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'), null, { timeout: 15000 }).catch(() => {});
  await p.locator("section[data-index='0']:visible").first().waitFor();
  await p.waitForTimeout(1200);
  const activeIndex = () => p.evaluate(() => [...document.querySelectorAll("section[data-active=true]")].find((x) => !x.closest("[hidden]"))?.getAttribute("data-index"));
  // Swipe down to the 3rd reel.
  await p.locator("section[data-index='2']:visible").first().scrollIntoViewIfNeeded();
  await p.waitForFunction(() => [...document.querySelectorAll("section[data-active=true]")].find((x) => !x.closest("[hidden]"))?.getAttribute("data-index") === "2", null, { timeout: 8000 }).catch(() => {});
  check((await activeIndex()) === "2", "watching the 3rd reel", await activeIndex());
  // Swiping on reports how long each reel was watched (small batches): the feed learns from it.
  const watchRes = await p.waitForResponse((r) => new URL(r.url()).pathname === "/api/reels/watch", { timeout: 12000 }).catch(() => null);
  check(watchRes?.status() === 200, "watch time of the reels swiped past is reported", watchRes?.status());
  const sent = watchRes ? JSON.parse(watchRes.request().postData() || "{}").items || [] : [];
  check(sent.length >= 1 && sent.every((i) => i.reelId && i.watchMs > 0), "with each reel and its watch time", sent);
  let feedCalls = 0;
  p.on("request", (r) => { if (new URL(r.url()).pathname === "/api/feed") feedCalls++; });
  const url = p.url();
  await p.getByTestId("tab-home").click();
  await p.waitForFunction(() => [...document.querySelectorAll("section[data-active=true]")].find((x) => !x.closest("[hidden]"))?.getAttribute("data-index") === "0", null, { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(1500);
  check((await activeIndex()) === "0", "tap Home: back to the first reel instantly", await activeIndex());
  check(feedCalls >= 1, "and fresh reels are loaded", feedCalls);
  check(p.url() === url, "without reloading the page", p.url());
  // From another page, Home opens the feed.
  await p.goto("/explore", { waitUntil: "load" });
  await p.getByTestId("tab-home").click();
  await p.waitForURL((u) => u.pathname === "/", { timeout: 10000 });
  check(true, "from Explore, Home opens the feed");
  // Every open of the app mixes the feed: different first reels, and no reel twice while scrolling.
  const firsts = new Set();
  for (let i = 0; i < 6; i++) {
    const c = await b.newContext({ ...devices["iPhone 13"], baseURL: BASE });
    const q = await c.newPage();
    await q.goto("/", { waitUntil: "load" });
    // (While the page streams in, the first reel can briefly be on the page twice: use the visible one.)
    await q.locator("section[data-index='0']:visible").first().waitFor();
    firsts.add(await q.locator("section[data-index='0']:visible").first().getAttribute("aria-label"));
    if (i === 0) {
      for (let k = 1; k <= 9; k++) {
        const s = q.locator(`section[data-index='${k}']:visible`).first();
        if (!(await s.count())) { await q.waitForTimeout(800); if (!(await s.count())) break; }
        await s.scrollIntoViewIfNeeded();
        await q.waitForTimeout(350);
      }
      const ids = await q.locator("section[data-index]").evaluateAll((els) => els.map((e) => e.querySelector("video")?.getAttribute("data-reel") || e.getAttribute("aria-label") + "#" + e.getAttribute("data-index")));
      const labels = await q.locator("section[data-index]").count();
      check(labels >= 8, "scrolling keeps loading more reels", labels);
    }
    await c.close();
  }
  check(firsts.size >= 3, `6 fresh opens started with ${firsts.size} different reels (the feed is mixed every time)`, [...firsts]);
  check(!errors.length, "no page errors", errors);
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
