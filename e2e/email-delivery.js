// Emails really go out: "Forgot password" sends an email that arrives, and its link resets the
// password (also for an account saved with capital letters in its email). The admin can send a
// test email, sees every email sent or failed in App health, and when the mail server is down the
// person still gets an answer quickly, the admin is told it failed (with the reason) and can copy a
// reset link to send by WhatsApp.
// Starts its own app server (port 3100) wired to a local test mail server.
//   node e2e/email-delivery.js
const { spawn } = require("node:child_process");
const { chromium, devices } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { startSmtp } = require("./lib/smtp-capture");

const PORT = 3100;
const BASE = `http://localhost:${PORT}`;
const SMTP_PORT = 2525;
let fails = 0;
const check = (c, m, x) => { console.log(`${c ? "✓" : "✗"} ${m}${c ? "" : " — got: " + String(JSON.stringify(x)).slice(0, 400)}`); if (!c) fails++; };
const settle = (p) => p.waitForFunction(() => !document.querySelector('div[hidden][id^="S:"]'), null, { timeout: 15000 }).catch(() => {});
const ADMIN = [process.env.ADMIN_EMAIL || "admin@numnum.app", process.env.ADMIN_PASSWORD || "admin1234"];

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

(async () => {
  const smtp = await startSmtp(SMTP_PORT);
  const app = spawn("npx", ["next", "start", "-p", String(PORT)], {
    env: { ...process.env, SMTP_HOST: "127.0.0.1", SMTP_PORT: String(SMTP_PORT), SMTP_USER: "no-reply@numnum.test", SMTP_PASS: "x", MAIL_FROM: "numnum <no-reply@numnum.test>", APP_URL: BASE },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  app.stdout.on("data", (d) => (serverLog += d));
  app.stderr.on("data", (d) => (serverLog += d));
  await waitFor(() => fetch(`${BASE}/login`).then((r) => r.ok, () => false), 60000);

  const db = new PrismaClient();
  // Saved with capital letters (as an account created outside the sign-up form can be).
  const stored = "Rana.Mail@NumNum.test";
  await db.user.deleteMany({ where: { email: { in: [stored, stored.toLowerCase()] } } });
  const u = await db.user.create({ data: { email: stored, name: "Rana Mail", passwordHash: await bcrypt.hash("old-password-1", 11), roles: { create: { role: "CUSTOMER" } } } });

  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices["iPhone 13"], baseURL: BASE, extraHTTPHeaders: { "x-forwarded-for": "10.31.0.1" } });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

  console.log("\nForgot password: the email arrives and its link works");
  await p.goto("/forgot-password", { waitUntil: "load" }); await settle(p);
  await p.fill("#email", "  rana.mail@numnum.TEST ");
  let t = Date.now();
  await p.getByRole("button", { name: "Send me a link" }).click();
  await p.getByTestId("forgot-sent").waitFor();
  check(Date.now() - t < 5000, `answered in ${Date.now() - t} ms`);
  const mail = await waitFor(() => smtp.messages.find((m) => m.to.some((x) => x.toLowerCase() === stored.toLowerCase())));
  check(!!mail, "the reset email arrived (to the address as saved)", smtp.messages.map((m) => m.to));
  const body = mail ? smtp.text(mail) : "";
  check(/Subject: Reset your numnum password/.test(body), "subject: Reset your numnum password");
  const link = (body.match(/https?:\/\/[^\s"<>]+\/reset-password\?token=[^\s"<>]+/) || [])[0];
  check(!!link && link.startsWith(BASE), "it carries the reset link", link);
  await p.goto(link.replace(BASE, ""), { waitUntil: "load" }); await settle(p);
  await p.fill("#password", "brand-new-pass-2"); await p.fill("#confirm", "brand-new-pass-2");
  await p.getByRole("button", { name: "Save new password" }).click();
  await p.waitForURL(/\/login\?reset=1/, { timeout: 15000 });
  await p.fill("#email", stored.toLowerCase()); await p.fill("#password", "brand-new-pass-2");
  await p.locator('form:has(#password) button[type=submit]').click();
  check(await p.waitForURL((x) => !x.pathname.startsWith("/login"), { timeout: 10000 }).then(() => true, () => false), "the new password logs in");

  console.log("\nAdmin: test email and the email log");
  const a = await (await b.newContext({ baseURL: BASE, extraHTTPHeaders: { "x-forwarded-for": "10.31.0.2" } })).newPage();
  a.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  await a.goto("/login"); await a.fill("#email", ADMIN[0]); await a.fill("#password", ADMIN[1]);
  await a.locator("form button[type=submit]").click(); await a.waitForURL((x) => !x.pathname.startsWith("/login"));
  await a.goto("/admin/settings", { waitUntil: "load" }); await settle(a);
  const before = smtp.messages.length;
  await a.getByTestId("email-test").click();
  await a.getByText(/Test email sent to/).waitFor({ timeout: 15000 });
  check(smtp.messages.length === before + 1 && smtp.messages.at(-1).to.some((x) => x.toLowerCase() === ADMIN[0].toLowerCase()), "“Send me a test email” arrives in the admin's inbox");
  await a.reload({ waitUntil: "load" }); await settle(a);
  check(/\d+ sent/.test(await a.getByTestId("email-health").innerText()), "App health shows the emails sent", await a.getByTestId("email-health").innerText());

  console.log("\nThe mail server is down");
  await smtp.close();
  const p2 = await ctx.newPage();
  await p2.goto("/forgot-password", { waitUntil: "load" }); await settle(p2);
  await p2.fill("#email", stored);
  t = Date.now();
  await p2.getByRole("button", { name: "Send me a link" }).click();
  await p2.getByTestId("forgot-sent").waitFor({ timeout: 30000 });
  check(Date.now() - t < 8000, `the person still gets an answer quickly (${Date.now() - t} ms)`);
  await a.goto(`/admin/customers/${u.id}`, { waitUntil: "load" }); await settle(a);
  await a.getByTestId("account-reset").click();
  await a.getByText(/couldn't be sent/).waitFor({ timeout: 20000 });
  check(true, "the admin is told the reset email failed (not “sent”)");
  await a.getByTestId("account-reset-link").click();
  await a.getByTestId("account-reset-link-value").waitFor();
  const copied = await a.getByTestId("account-reset-link-value").inputValue();
  check(copied.startsWith(`${BASE}/reset-password?token=`), "“Copy reset link” gives a link to send by WhatsApp");
  const r = await fetch(copied);
  check(r.ok && !/reset-invalid/.test(await r.text()), "and that link works");
  await a.goto("/admin/settings", { waitUntil: "load" }); await settle(a);
  const health = await a.getByTestId("email-health").innerText();
  check(/[1-9]\d* failed/.test(health) && /Reset your numnum password/.test(health) && /ECONNREFUSED|connect/i.test(health), "App health lists the failed email with its reason", health.slice(0, 400));

  check(!errors.length, "no page errors", errors);
  check(!/Unhandled|TypeError|prisma:error/.test(serverLog), "no server errors", serverLog.match(/.*(Unhandled|TypeError|prisma:error).*/)?.[0]);
  await db.user.delete({ where: { id: u.id } }).catch(() => {});
  await b.close();
  await db.$disconnect();
  app.kill("SIGTERM");
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
  process.exit(fails ? 1 : 0);
})();
