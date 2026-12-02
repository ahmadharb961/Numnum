import nodemailer from "nodemailer";
import { prisma } from "./db";

// Billing emails through an SMTP mailbox (e.g. Hostinger: smtp.hostinger.com:465).
// Dashboard notifications are always stored; email is best-effort and only sent
// when SMTP is configured.

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;

function getTransport() {
  if (transport) return transport;
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  const port = Number(SMTP_PORT || 465);
  // Short timeouts: a slow or unreachable mail server must not leave someone waiting on a screen
  // (nodemailer's defaults are minutes). A failed attempt is retried once, then reported.
  transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return transport;
}

/** Each email's outcome, for Admin → Settings → App health (a failure there says why). */
async function note(ok: boolean, to: string, subject: string, error?: string) {
  await prisma.analyticsEvent
    .create({ data: { type: ok ? "email_sent" : "email_failed", data: { to, subject: subject.slice(0, 120), ...(error ? { error: error.slice(0, 300) } : {}) } } })
    .catch(() => {});
}

/** Sends with one retry; never throws. true = the mail server accepted it. */
async function deliver(to: string, subject: string, text: string, html: string): Promise<boolean> {
  const t = getTransport();
  if (!t) {
    console.error("[email] not sent: SMTP is not set up (SMTP_HOST, SMTP_USER, SMTP_PASS)");
    await note(false, to, subject, "Email isn't set up on the server (SMTP settings missing)");
    return false;
  }
  let last = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text, html });
      await note(true, to, subject);
      return true;
    } catch (e) {
      last = (e as Error).message || String(e);
      console.error(`[email] attempt ${attempt} failed`, last);
      // A wrong login or a refused address won't fix itself: don't retry those.
      if (/auth|535|550|553|invalid/i.test(last)) break;
      if (attempt === 1) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  await note(false, to, subject, last);
  return false;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The plain-text email in a simple branded layout: logo on top, links clickable. */
export function emailHtml(text: string) {
  const app = (process.env.APP_URL || "").replace(/\/$/, "");
  const body = esc(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#f03a08;word-break:break-all">$1</a>')
    .replace(/\n/g, "<br>");
  const logo = app
    ? `<a href="${app}"><img src="${app}/logo/numnum-email.png" width="96" height="58" alt="numnum" style="display:block;border:0;width:96px;height:auto"></a>`
    : `<div style="font:900 26px Arial,sans-serif;color:#ff5412">numnum</div>`;
  return `<!doctype html><html><body style="margin:0;background:#fdf8f2;padding:24px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:0 4px 16px">${logo}</td></tr><tr><td style="background:#ffffff;border-radius:16px;padding:24px;font:15px/1.6 Arial,Helvetica,sans-serif;color:#16120f">${body}</td></tr><tr><td style="padding:16px 4px;font:12px Arial,sans-serif;color:#7a706b">numnum · Watch it. Crave it. Order it.</td></tr></table></td></tr></table></body></html>`;
}

/** A designed HTML email (with a plain-text version for clients that don't show HTML). */
export async function sendRichEmail(to: string, subject: string, html: string, text: string): Promise<boolean> {
  return deliver(to, subject, text, html);
}

export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  return deliver(to, subject, text, emailHtml(text));
}
