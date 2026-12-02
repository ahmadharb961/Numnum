import { prisma } from "@/server/db";
import { Section } from "@/components/dashboard/page";
import { formatDateTime } from "@/lib/utils";
import { EmailTestButton } from "./email-test-button";

type Report = { path: string; message: string; stack?: string | null; hydration?: boolean; serverOnly?: string[]; clientOnly?: string[]; ua?: string };

/** Page errors reported by customers' phones in the last 14 days, grouped by error and page. */
export async function AppHealth() {
  const rows = await prisma.analyticsEvent.findMany({ where: { type: "client_error", createdAt: { gte: new Date(Date.now() - 14 * 86400_000) } }, orderBy: { createdAt: "desc" }, take: 300, select: { createdAt: true, deviceKey: true, data: true } });
  const groups = new Map<string, { r: Report; count: number; devices: Set<string>; last: Date }>();
  for (const row of rows) {
    const r = row.data as Report;
    const key = `${r.message}|${r.path.split("?")[0]}`;
    const g = groups.get(key) ?? { r, count: 0, devices: new Set<string>(), last: row.createdAt };
    g.count++;
    if (row.deviceKey) g.devices.add(row.deviceKey);
    groups.set(key, g);
  }
  const list = [...groups.values()].sort((a, b) => b.count - a.count);
  return (
    <Section title="App health" description="Errors on customers' phones in the last 14 days. Each one comes with the page and what went wrong, so it can be fixed.">
      {!list.length ? (
        <p className="text-sm font-semibold text-green-700" data-testid="app-health-ok">
          ✓ No errors reported.
        </p>
      ) : (
        <ul className="space-y-3" data-testid="app-health-list">
          {list.slice(0, 20).map(({ r, count, devices, last }) => (
            <li key={`${r.message}|${r.path}`} className="rounded-xl bg-cream p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <b className="break-all">{r.hydration ? "Page drawn differently on the phone (React #418)" : r.message}</b>
                <span className="text-xs text-ink-muted">
                  {count}× · {devices.size} device{devices.size === 1 ? "" : "s"} · last {formatDateTime(last)}
                </span>
              </div>
              <div className="mt-1 break-all font-mono text-xs text-ink-muted">{r.path}</div>
              {r.hydration && (r.serverOnly?.length || r.clientOnly?.length) ? (
                <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
                  <div>
                    <div className="font-semibold">Server sent</div>
                    <div className="break-all font-mono">{r.serverOnly?.join(" · ") || "—"}</div>
                  </div>
                  <div>
                    <div className="font-semibold">Phone drew</div>
                    <div className="break-all font-mono">{r.clientOnly?.join(" · ") || "—"}</div>
                  </div>
                </div>
              ) : null}
              {r.ua && <div className="mt-1 truncate text-[11px] text-ink-muted">{r.ua}</div>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

type EmailEvent = { to: string; subject: string; error?: string };

/** Emails (password resets, receipts, invoices) in the last 14 days: how many went out, and every failure with its reason. */
export async function EmailHealth() {
  const since = new Date(Date.now() - 14 * 86400_000);
  const [sent, failed, lastFailures, lastSent] = await Promise.all([
    prisma.analyticsEvent.count({ where: { type: "email_sent", createdAt: { gte: since } } }),
    prisma.analyticsEvent.count({ where: { type: "email_failed", createdAt: { gte: since } } }),
    prisma.analyticsEvent.findMany({ where: { type: "email_failed", createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 15, select: { createdAt: true, data: true } }),
    prisma.analyticsEvent.findFirst({ where: { type: "email_sent" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
  ]);
  return (
    <Section title="Emails" description="Password resets, receipts and invoices sent in the last 14 days. A failed email is listed with the reason; if one never arrives, check the person's spam folder.">
      <div className="space-y-3" data-testid="email-health">
        <p className="text-sm">
          <b className="text-green-700">{sent} sent</b>
          {" · "}
          <b className={failed ? "text-red-700" : "text-ink-muted"}>{failed} failed</b>
          {lastSent && <span className="text-ink-muted"> · last sent {formatDateTime(lastSent.createdAt)}</span>}
        </p>
        {lastFailures.length > 0 && (
          <ul className="space-y-2">
            {lastFailures.map((f, i) => {
              const d = f.data as EmailEvent;
              return (
                <li key={i} className="rounded-xl bg-red-50 p-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <b className="break-all">{d.subject}</b>
                    <span className="text-xs text-ink-muted">{formatDateTime(f.createdAt)}</span>
                  </div>
                  <div className="break-all text-xs text-ink-muted">to {d.to}</div>
                  {d.error && <div className="mt-1 break-all font-mono text-xs text-red-700">{d.error}</div>}
                </li>
              );
            })}
          </ul>
        )}
        <EmailTestButton />
      </div>
    </Section>
  );
}
