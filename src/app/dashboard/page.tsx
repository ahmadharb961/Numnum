import type { Metadata } from "next";
import Link from "@/components/link";
import { ArrowRight, CheckCircle2, Circle } from "lucide-react";
import { requireRestaurant, canAccess } from "@/server/auth";
import { onboardingChecklist } from "@/server/restaurants";
import { DashPage, Section } from "@/components/dashboard/page";
import { Alert, Badge } from "@/components/ui/misc";
import { getLocale, getT } from "@/i18n/server";
import { RestoOverviewBody } from "@/components/dashboard/resto-overview";
import { SETUP_STEPS, setupHref } from "@/lib/setup-steps";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Overview") };
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ welcome?: string; days?: string; day?: string }> }) {
  const [t, locale] = await Promise.all([getT(), getLocale()]);
  const ctx = await requireRestaurant();
  const r = ctx.restaurant;
  const sp = await searchParams;
  const days = [7, 30, 90].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const day = sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : undefined;
  const steps = await onboardingChecklist(r.id);
  const doneKeys = new Set(steps.filter((s) => s.done).map((s) => s.key));
  const setup = SETUP_STEPS.map((s) => ({ ...s, done: s.covers.every((k) => doneKeys.has(k)) }));
  const done = setup.filter((s) => s.done).length;
  const nextStep = setup.find((s) => !s.done);
  // Until the restaurant is live its stats are all zero: keep the screen on the setup.
  const live = r.status === "ACTIVE" || r.status === "SUSPENDED";
  const owner = canAccess(ctx.staffRole, "OWNER");

  return (
    <DashPage
      title={t("Hi, {name}", { name: ctx.user.name.split(" ")[0] })}
      description={
        <span className="inline-flex flex-wrap items-center gap-2">
          {r.displayName}
          <Badge tone={r.status === "ACTIVE" ? "green" : r.status === "PENDING_APPROVAL" ? "amber" : r.status === "SUSPENDED" ? "red" : "gray"}>{t(r.status === "PENDING_APPROVAL" ? "Pending approval" : r.status.toLowerCase())}</Badge>
          {r.verificationStatus === "APPROVED" && <Badge tone="blue">{t("Verified")}</Badge>}
        </span>
      }
      actions={
        <div className="flex rounded-xl bg-black/5 p-1 text-xs font-semibold">
          {[7, 30, 90].map((d) => (
            <Link key={d} href={d === 30 ? "/dashboard" : `/dashboard?days=${d}`} scroll={false} className={`rounded-lg px-3 py-1.5 ${d === days ? "bg-white shadow-sm" : "text-ink-muted"}`}>
              {t("{n} days", { n: d })}
            </Link>
          ))}
        </div>
      }
    >
      {sp.welcome && <Alert tone="green" className="mb-5">{t("Welcome to numnum! Follow the steps below to start receiving orders.")}</Alert>}
      {nextStep && (
        <Section title={t("Get set up")} description={t("{done} of {total} done", { done, total: setup.length })}>
          <div className="mb-3 h-2 overflow-hidden rounded-full bg-black/5">
            <div className="h-full rounded-full bg-brand-500" style={{ width: `${(done / setup.length) * 100}%` }} />
          </div>
          <ol className="grid gap-1 sm:grid-cols-2">
            {setup.map((s, i) => (
              <li key={s.key}>
                <Link href={setupHref(s.key)} className="flex items-center gap-3 rounded-xl px-2 py-2 text-sm hover:bg-black/[0.03]">
                  {s.done ? <CheckCircle2 className="h-5 w-5 text-emerald-500" /> : <Circle className="h-5 w-5 text-ink-muted/40" />}
                  <span className={s.done ? "text-ink-muted line-through" : "font-semibold"}>
                    {i + 1}. {t(s.title)}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
          <Link href={setupHref(nextStep.key)} className="mt-4 inline-flex h-11 items-center gap-1.5 rounded-xl bg-brand-500 px-4 text-sm font-bold text-white hover:bg-brand-600">
            {t(done ? "Continue setup" : "Start setup")}
            <ArrowRight className="h-4 w-4 rtl:rotate-180" />
          </Link>
        </Section>
      )}

      {live && (
        <RestoOverviewBody
          t={t}
          locale={locale}
          rid={r.id}
          slug={r.slug}
          cur={r.currency}
          range={days}
          day={day}
          owner={owner}
          manager={canAccess(ctx.staffRole, "MANAGER")}
          online={r.orderingEnabled}
          orderingReady={!!r.agreementAcceptedAt && r.status === "ACTIVE"}
        />
      )}
    </DashPage>
  );
}
