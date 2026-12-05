// Reels are compressed on the uploader's phone before upload (TikTok size: 720p, ~1 Mbps): a
// camera-quality video arrives much smaller, still a proper video (same length, sound, portrait);
// a video that's already light is uploaded exactly as it is. Restaurant and creator upload screens.
//   BASE_URL=http://localhost:3000 node e2e/phone-compress.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium, devices } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const STORAGE = path.resolve(process.env.STORAGE_DIR || "./storage");
let fails = 0;
const check = (c, m, x) => { console.log(`${c ? "✓" : "✗"} ${m}${c ? "" : " — got: " + JSON.stringify(x)}`); if (!c) fails++; };
let ip = 80;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nn-pc-"));
const ff = (args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args]);
// A phone-camera-like clip: 1080×1920, 30 fps, ~8 Mbps, with sound, 12 s, moving picture.
const HEAVY = path.join(dir, "camera.mp4");
ff(["-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=12", "-f", "lavfi", "-i", "sine=frequency=440:duration=12", "-c:v", "libx264", "-preset", "veryfast", "-b:v", "8M", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-shortest", HEAVY]);
// Already light: 480×854 at ~500 kbps.
const LIGHT = path.join(dir, "light.mp4");
ff(["-f", "lavfi", "-i", "testsrc2=size=480x854:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:v", "libx264", "-preset", "veryfast", "-b:v", "500k", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-shortest", LIGHT]);
const probe = (f) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration,bit_rate", "-of", "json", f]).toString());

(async () => {
  const db = new PrismaClient();
  const b = await chromium.launch();
  const errors = [];
  async function as(email) {
    const ctx = await b.newContext({ ...devices["Pixel 7"], baseURL: BASE, extraHTTPHeaders: { "x-forwarded-for": `10.7.9.${ip++}` } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${email}: ${String(e).slice(0, 160)}`));
    await p.addLocatorHandler(p.getByRole("dialog", { name: "How was your order?" }), async () => p.getByRole("button", { name: "Not now" }).click({ timeout: 3000 }).catch(() => {}));
    await p.goto("/login");
    await p.fill("#email", email);
    await p.fill("#password", "demo1234");
    await p.locator("form button[type=submit]").click();
    await p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
    return p;
  }
  // Upload a file on a screen; returns the stored upload (what left the phone) and timings.
  async function upload(p, screen, file, input) {
    const since = new Date();
    await p.goto(screen, { waitUntil: "networkidle" });
    const t0 = Date.now();
    await p.locator(input).setInputFiles(file);
    const sawPreparing = await p.getByText(/Preparing video/).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    await p.getByText("Uploaded", { exact: true }).first().waitFor({ timeout: 180000 });
    const ms = Date.now() - t0;
    const asset = await db.mediaAsset.findFirst({ where: { kind: "VIDEO", createdAt: { gte: since } }, orderBy: { createdAt: "desc" } });
    const raw = asset ? path.join(STORAGE, "private", asset.storageKey) : "";
    return { asset, raw, ms, sawPreparing };
  }

  const before = fs.statSync(HEAVY).size;
  for (const [who, email, screen, input] of [
    ["Restaurant", "owner@burgerhouse.demo", "/dashboard/reels/new", "input[type=file][accept*=video]"],
    ["Creator", "mrfoodies@numnum.demo", "/creator/new", "[data-testid=video-input]"],
  ]) {
    console.log(`\n${who}: a camera-quality video (1080p, ~8 Mbps, ${(before / 1e6).toFixed(1)} MB)`);
    const p = await as(email);
    const r = await upload(p, screen, HEAVY, input);
    check(r.sawPreparing, "the phone shows “Preparing video…” first");
    check(!!r.asset && fs.existsSync(r.raw), "the upload arrived", r.asset?.storageKey);
    if (r.asset && fs.existsSync(r.raw)) {
      const after = r.asset.sizeBytes;
      const info = probe(r.raw);
      const v = info.streams.find((s) => s.codec_type === "video");
      const a = info.streams.find((s) => s.codec_type === "audio");
      console.log(`  ${(before / 1e6).toFixed(1)} MB → ${(after / 1e6).toFixed(2)} MB (${Math.round((after / before) * 100)}%), ${v?.width}×${v?.height}, ${Math.round(Number(info.format.bit_rate) / 1000)} kbps, ${(r.ms / 1000).toFixed(1)} s from picking the video to uploaded`);
      check(after < before / 4, "what's uploaded is at most a quarter of the original", { before, after });
      check(v?.codec_name === "h264" && v.width === 720 && v.height === 1280, "720×1280 H.264 (portrait kept)", v);
      check(Number(info.format.bit_rate) < 1_400_000, "about 1 Mbps", info.format.bit_rate);
      check(Math.abs(Number(info.format.duration) - 12) < 0.6, "same length (12 s)", info.format.duration);
      check(!!a, "sound kept", info.streams.map((s) => s.codec_type));
    }
    await p.context().close();
  }

  console.log("\nAn already-light video is uploaded exactly as it is");
  {
    const p = await as("owner@burgerhouse.demo");
    const r = await upload(p, "/dashboard/reels/new", LIGHT, "input[type=file][accept*=video]");
    check(!!r.asset && r.asset.sizeBytes === fs.statSync(LIGHT).size, "same file, same size", { stored: r.asset?.sizeBytes, original: fs.statSync(LIGHT).size });
    await p.context().close();
  }

  check(!errors.length, "no page errors", errors);
  await b.close();
  await db.$disconnect();
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
