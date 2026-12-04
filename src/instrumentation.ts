// Runs once when the server starts (Next.js). Keeps the app warm between visitors: every few
// minutes it refreshes the feed's shared data, which also keeps the database connection open. So
// the first person after a quiet spell (night, early morning) never waits for the app to reconnect
// to the database and rebuild its caches (that once took 3.5 s on the live site).
const EVERY_MS = 4 * 60_000;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production" || process.env.NN_KEEP_WARM === "off") return;
  const { warmFeed } = await import("./server/feed");
  const tick = () => void warmFeed();
  setTimeout(tick, 5_000).unref?.();
  setInterval(tick, EVERY_MS).unref?.();
}
