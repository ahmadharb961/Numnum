// Keeps the app warm between visitors: every few minutes it refreshes the feed's shared data, which
// also keeps the database connection open. So the first person after a quiet spell (night, early
// morning) never waits for the app to reconnect to the database and rebuild its caches (that once
// took 3.5 s on the live site).
import { warmFeed } from "./server/feed";
import { syncStreamDownloads } from "./server/stream";
import { compressStep } from "./server/compress";

const EVERY_MS = 4 * 60_000;

if (process.env.NODE_ENV === "production" && process.env.NN_KEEP_WARM !== "off") {
  // Also asks Cloudflare for the single-file (MP4) copy of new reels, used for instant starts.
  const tick = () => {
    void warmFeed();
    void syncStreamDownloads(10).catch(() => {});
  };
  setTimeout(tick, 5_000).unref?.();
  setInterval(tick, EVERY_MS).unref?.();
  // Heavy reels compressed to TikTok size (server/compress): OFF on this server. On Hostinger's shared
  // CPU it slowed the whole app without finishing a reel. Only runs where NN_COMPRESS=on.
  if (process.env.NN_COMPRESS === "on") {
    const compress = () => void compressStep().then((r) => r !== "nothing to do" && r !== "skip" && console.log("[compress]", r));
    setTimeout(compress, 20_000).unref?.();
    setInterval(compress, 60_000).unref?.();
  }
}
