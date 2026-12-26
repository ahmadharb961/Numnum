// Keeps the app warm between visitors: every few minutes it refreshes the feed's shared data, which
// also keeps the database connection open. So the first person after a quiet spell (night, early
// morning) never waits for the app to reconnect to the database and rebuild its caches (that once
// took 3.5 s on the live site).
import { warmFeed } from "./server/feed";
import { remindUnacceptedOrders } from "./server/order-reminders";
import { syncLightFilesToR2 } from "./server/r2";
import { copyNewReelsToR2 } from "./server/hls-copy";

const EVERY_MS = 4 * 60_000;

if (process.env.NODE_ENV === "production" && process.env.NN_KEEP_WARM !== "off") {
  const tick = () => void warmFeed();
  setTimeout(tick, 5_000).unref?.();
  setInterval(tick, EVERY_MS).unref?.();
  // New orders nobody has accepted: alert the restaurant's phones again, once a minute.
  setInterval(() => void remindUnacceptedOrders().catch((e) => console.error("[orders] reminders", e)), 30_000).unref?.();
}

// Light reel files kept with the code go to Cloudflare R2 once (skipped when already there).
if (process.env.NODE_ENV === "production") setTimeout(() => void syncLightFilesToR2().catch((e) => console.error("[r2] sync", e)), 20_000).unref?.();

// New reels: copy Cloudflare Stream's qualities to R2 (automatic quality from v.oviff.com), every 3 minutes.
if (process.env.NODE_ENV === "production") {
  const copy = () => void copyNewReelsToR2().catch((e) => console.error("[hls] copy", e));
  setTimeout(copy, 60_000).unref?.();
  setInterval(copy, 3 * 60_000).unref?.();
}
