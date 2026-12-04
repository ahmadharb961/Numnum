// Keeps the app warm between visitors: every few minutes it refreshes the feed's shared data, which
// also keeps the database connection open. So the first person after a quiet spell (night, early
// morning) never waits for the app to reconnect to the database and rebuild its caches (that once
// took 3.5 s on the live site).
import { warmFeed } from "./server/feed";
import { syncStreamDownloads } from "./server/stream";

const EVERY_MS = 4 * 60_000;

if (process.env.NODE_ENV === "production" && process.env.NN_KEEP_WARM !== "off") {
  // Also asks Cloudflare for the single-file (MP4) copy of new reels, used for instant starts.
  const tick = () => {
    void warmFeed();
    void syncStreamDownloads(10).catch(() => {});
  };
  setTimeout(tick, 5_000).unref?.();
  setInterval(tick, EVERY_MS).unref?.();
}
