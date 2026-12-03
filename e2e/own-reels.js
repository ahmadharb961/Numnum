// Nobody sees their own reels in their feeds, and nobody can follow themselves: a creator, logged
// in, never gets their own reels in For you or Following and has no follow button on them; a
// restaurant owner never gets their restaurant's reels and has no Follow button on their own page;
// the server refuses following your own restaurant. Everyone else still sees and follows them.
//   BASE_URL=http://localhost:3000 node e2e/own-reels.js
const { chromium, devices } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const BASE = process.env.BASE_URL || "http://localhost:3000";
let fails = 0;
const check = (c, m, x) => { console.log(`${c ? "✓" : "✗"} ${m}${c ? "" : " — got: " + String(JSON.stringify(x)).slice(0, 400)}`); if (!c) fails++; };
const settle = (p) => p.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'), null, { timeout: 15000 }).catch(() => {});

(async () => {
  const db = new PrismaClient();
  const creator = await db.creator.findUniqueOrThrow({ where: { handle: "mr.foodies" } });
  const bh = await db.restaurant.findFirstOrThrow({ where: { slug: "burger-house" } });
  // The creator's own public reel (a Burger House dish), made here if the demo data has none.
  let creatorReels = await db.reel.findMany({ where: { creatorId: creator.id, status: "READY", visibility: "PUBLISHED", tagStatus: "ACCEPTED" }, select: { id: true } });
  if (!creatorReels.length) {
    const base = await db.reel.findFirstOrThrow({ where: { restaurantId: bh.id, status: "READY", visibility: "PUBLISHED", creatorId: null } });
    const r = await db.reel.create({ data: { restaurantId: bh.id, menuItemId: base.menuItemId, videoAssetId: base.videoAssetId, videoUrl: base.videoUrl, posterUrl: base.posterUrl, caption: "My take on the smash burger", creatorId: creator.id, tagStatus: "ACCEPTED", status: "READY", visibility: "PUBLISHED", publishedAt: new Date(Date.now() - 600_000) } });
    creatorReels = [{ id: r.id }];
  }
  check(creatorReels.length > 0, `the creator has a public reel (${creatorReels.length})`);
  const b = await chromium.launch();
  const errors = [];
  async function as(email, pw, ip) {
    const ctx = await b.newContext({ ...devices["iPhone 13"], baseURL: BASE, extraHTTPHeaders: { "x-forwarded-for": ip } });
    await ctx.addCookies([{ name: "nn_lang", value: "en", url: BASE }]);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${email}: ${String(e).slice(0, 160)}`));
    await p.addLocatorHandler(p.getByRole("dialog", { name: /How was your order\?/ }), async () => p.getByRole("button", { name: /^Not now$/ }).click({ timeout: 3000 }).catch(() => {}));
    await p.goto("/login"); await p.fill("#email", email); await p.fill("#password", pw);
    await p.locator("form button[type=submit]").click(); await p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
    return p;
  }
  // Every reel of a feed (all pages), as the logged-in person sees them.
  async function wholeFeed(p, tab) {
    const all = [];
    let cursor = 0;
    for (let i = 0; i < 40 && cursor !== null; i++) {
      const res = await p.request.get(`/api/feed?cursor=${cursor}${tab ? `&tab=${tab}` : ""}`);
      const j = await res.json();
      all.push(...j.reels);
      cursor = j.nextCursor;
    }
    return all;
  }

  console.log("\nAs the creator (Mr. Foodies)");
  const c = await as("mrfoodies@numnum.demo", "demo1234", "10.81.0.1");
  // Following the restaurant they tag must not bring their own reels back either.
  await c.request.post("/api/follow", { data: { restaurantId: bh.id, follow: true } });
  const forYou = await wholeFeed(c);
  check(forYou.length > 0 && !forYou.some((r) => r.creator?.handle === "mr.foodies"), `For you: ${forYou.length} reels, none of their own`, forYou.filter((r) => r.creator?.handle === "mr.foodies").map((r) => r.id));
  const following = await wholeFeed(c, "following");
  check(!following.some((r) => r.creator?.handle === "mr.foodies"), `Following: ${following.length} reels, none of their own`);
  await c.goto("/", { waitUntil: "load" }); await settle(c);
  await c.locator("section[data-index='0']:visible").first().waitFor();
  check(true, "the home feed opens");
  // Their own reel opened from their profile: no follow button on it.
  await c.goto(`/c/mr.foodies/reels/${creatorReels[0].id}`, { waitUntil: "load" }); await settle(c);
  await c.locator("section[data-active=true]:visible").first().waitFor();
  check((await c.locator("section[data-active=true]:visible [data-testid=follow-button]").count()) === 0, "their own reel (from their profile) has no follow button");
  const selfFollow = await c.request.post("/api/follow", { data: { restaurantId: bh.id, follow: false } });
  check(selfFollow.ok(), "(cleanup) unfollowed Burger House");

  console.log("\nAs the restaurant owner (Burger House)");
  const o = await as("owner@burgerhouse.demo", "demo1234", "10.81.0.2");
  const ownerFeed = await wholeFeed(o);
  check(ownerFeed.length > 0 && !ownerFeed.some((r) => r.restaurant.id === bh.id), `For you: ${ownerFeed.length} reels, none of Burger House's`, ownerFeed.filter((r) => r.restaurant.id === bh.id).length);
  const res = await o.request.post("/api/follow", { data: { restaurantId: bh.id, follow: true } });
  check(res.status() === 400 && /own restaurant/.test((await res.json()).error || ""), "the server refuses following your own restaurant", res.status());
  await o.goto("/r/burger-house", { waitUntil: "load" }); await settle(o);
  check((await o.getByRole("button", { name: /^Follow/ }).count()) === 0, "no Follow button on your own restaurant page");

  console.log("\nAnyone else");
  const u = await as("customer@numnum.demo", "demo1234", "10.81.0.3");
  const theirs = await wholeFeed(u);
  check(theirs.some((r) => r.creator?.handle === "mr.foodies") && theirs.some((r) => r.restaurant.id === bh.id), "still see the creator's and Burger House's reels");
  await u.goto("/r/burger-house", { waitUntil: "load" }); await settle(u);
  check((await u.getByRole("button", { name: /^(Follow|Following)/ }).count()) > 0, "and can follow Burger House");

  check(!errors.length, "no page errors", errors);
  await b.close();
  await db.$disconnect();
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
