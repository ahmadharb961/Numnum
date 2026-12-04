// Tapping the Restaurants tab shows the food category pictures at once, never empty circles first:
// they're loaded in the background while the first reel plays, kept on the phone (cache headers),
// and drawn with the page. Checked on the first tap and on coming back to the tab.
//   BASE_URL=http://localhost:3000 node e2e/category-tiles.js
const { chromium, devices } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
let fails = 0;
const check = (c, m, x) => { console.log(`${c ? "✓" : "✗"} ${m}${c ? "" : " — got: " + String(JSON.stringify(x)).slice(0, 400)}`); if (!c) fails++; };

(async () => {
  // Cache headers: the pictures are kept on the phone.
  const head = await fetch(`${BASE}/categories/burgers.webp`, { method: "HEAD" });
  check(/max-age=604800/.test(head.headers.get("cache-control") || ""), "category pictures are kept on the phone for a week", head.headers.get("cache-control"));

  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices["iPhone 13"], baseURL: BASE });
  await ctx.addCookies([{ name: "nn_lang", value: "en", url: BASE }]);
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  // Like a person: the app opens on the reels, a reel plays for a few seconds.
  await p.goto("/", { waitUntil: "load" });
  await p.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'), null, { timeout: 15000 }).catch(() => {});
  await p.waitForTimeout(4000);
  // Every category tile visible on screen, the moment the Restaurants screen appears: is its picture drawn?
  const tilesAtOnce = () =>
    p.evaluate(
      () =>
        new Promise((resolve) => {
          const look = () => {
            const imgs = [...document.querySelectorAll('section[aria-label="Food categories"] img')].filter((i) => !i.closest("[hidden]"));
            if (!imgs.length) return requestAnimationFrame(look);
            const onScreen = imgs.filter((i) => i.getBoundingClientRect().left < innerWidth);
            resolve({ total: onScreen.length, drawn: onScreen.filter((i) => i.complete && i.naturalWidth > 0).length });
          };
          look();
        }),
    );
  const tab = (name) => p.locator("nav.fixed").getByRole("link", { name, exact: true });
  await tab("Restaurants").click();
  const first = await tilesAtOnce();
  check(first.total >= 4 && first.drawn === first.total, `first tap on Restaurants: ${first.drawn}/${first.total} category pictures already there`, first);
  await p.waitForTimeout(1500);
  await tab("Explore").click();
  await p.waitForURL(/\/explore/);
  await p.waitForTimeout(1500);
  await tab("Restaurants").click();
  const again = await tilesAtOnce();
  check(again.total >= 4 && again.drawn === again.total, `back to Restaurants: ${again.drawn}/${again.total} already there`, again);

  // A fresh phone straight onto Restaurants (nothing loaded before): the pictures come with the page.
  const ctx2 = await b.newContext({ ...devices["iPhone 13"], baseURL: BASE });
  const q = await ctx2.newPage();
  await q.goto("/restaurants", { waitUntil: "load" });
  const cold = await q.evaluate(() => {
    const imgs = [...document.querySelectorAll('section[aria-label="Food categories"] img')].filter((i) => !i.closest("[hidden]") && i.getBoundingClientRect().left < innerWidth);
    return { total: imgs.length, drawn: imgs.filter((i) => i.complete && i.naturalWidth > 0).length };
  });
  check(cold.total >= 4 && cold.drawn === cold.total, `opening Restaurants directly: ${cold.drawn}/${cold.total} there when the page finishes loading`, cold);

  check(!errors.length, "no page errors", errors);
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
