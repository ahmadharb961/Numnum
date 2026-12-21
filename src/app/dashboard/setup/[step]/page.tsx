import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2, Plus } from "lucide-react";
import Link from "@/components/link";
import { requireRestaurant, canAccess } from "@/server/auth";
import { prisma } from "@/server/db";
import { getSettings } from "@/server/settings";
import { onboardingChecklist } from "@/server/restaurants";
import { streamConfigured } from "@/server/stream";
import { menuPhotoAvailable } from "@/server/menu-photo";
import { SetupInfoForm, OrderingForm } from "@/components/dashboard/settings-forms";
import { MenuImporter } from "@/components/dashboard/menu-importer";
import { CsvImporter } from "@/components/dashboard/csv-importer";
import { BulkPhotos } from "@/components/dashboard/bulk-photos";
import { ReelUploader } from "@/components/dashboard/reel-uploader";
import { AcceptAgreement, PublishButton } from "@/components/dashboard/simple-actions";
import { AgreementText } from "@/components/agreement-text";
import { Alert } from "@/components/ui/misc";
import { formatMoney, minorDigits } from "@/lib/money";
import { formatPhone } from "@/lib/phone";
import { normalizeZones } from "@/lib/geo";
import { PUBLISH_REQUIRED, SETUP_STEPS, setupHref, type SetupStepKey } from "@/lib/setup-steps";
import { getT } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t("Set up your restaurant") };
}

/** The guided setup: one screen per step, with progress and Back / Next. */
export default async function SetupStepPage({ params }: { params: Promise<{ step: string }> }) {
  const t = await getT();
  const { step } = await params;
  const index = SETUP_STEPS.findIndex((s) => s.key === step);
  if (index < 0) notFound();
  const current = SETUP_STEPS[index];
  const key = current.key as SetupStepKey;
  const ctx = await requireRestaurant("MANAGER");
  const r = ctx.restaurant;
  const owner = canAccess(ctx.staffRole, "OWNER");
  const checklist = await onboardingChecklist(r.id);
  const doneKeys = new Set(checklist.filter((c) => c.done).map((c) => c.key));
  const stepDone = (s: (typeof SETUP_STEPS)[number]) => s.covers.every((k) => doneKeys.has(k));
  const prev = SETUP_STEPS[index - 1];
  const next = SETUP_STEPS[index + 1];
  const nextHref = next ? setupHref(next.key) : "/dashboard";
  const done = stepDone(current);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-5 lg:pt-8">
      <div className="mb-3 flex items-center justify-between text-sm">
        <span className="font-semibold text-ink-muted">{t("Step {n} of {total}", { n: index + 1, total: SETUP_STEPS.length })}</span>
        <Link href="/dashboard" className="font-semibold text-ink-muted hover:text-ink">
          {t("Finish later")}
        </Link>
      </div>
      <ol className="mb-6 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${SETUP_STEPS.length}, minmax(0, 1fr))` }} aria-label={t("Setup progress")}>
        {SETUP_STEPS.map((s, i) => (
          <li key={s.key}>
            <Link href={setupHref(s.key)} aria-label={t(s.title)} aria-current={i === index ? "step" : undefined} className={`block h-1.5 rounded-full ${i === index ? "bg-brand-500" : stepDone(s) ? "bg-emerald-500" : "bg-black/10"}`} />
          </li>
        ))}
      </ol>
      <h1 className="flex items-center gap-2 text-2xl font-black tracking-tight">
        {t(current.title)}
        {done && <CheckCircle2 className="h-6 w-6 text-emerald-500" aria-label={t("Done")} />}
      </h1>
      <p className="mt-1 text-sm text-ink-muted">{t(current.why)}</p>

      <div className="card mt-5 p-4 sm:p-5">
        {key === "info" && <InfoStep r={r} next={nextHref} />}
        {key === "delivery" && (owner ? <DeliveryStep r={r} next={nextHref} /> : <OwnerOnly />)}
        {key === "menu" && <MenuStep restaurantId={r.id} currency={r.currency} />}
        {key === "photos" && <PhotosStep restaurantId={r.id} />}
        {key === "reel" && <ReelStep restaurantId={r.id} live={r.status === "ACTIVE"} restricted={r.restrictReels} next={nextHref} />}
        {key === "live" && (owner ? <LiveStep r={r} checklist={checklist} /> : <OwnerOnly />)}
      </div>

      <nav className="mt-5 flex items-center justify-between gap-3">
        {prev ? (
          <Link href={setupHref(prev.key)} className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-bold text-ink-muted hover:bg-black/5">
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
            {t("Back")}
          </Link>
        ) : (
          <span />
        )}
        <Link href={nextHref} className={`inline-flex h-11 items-center gap-1.5 rounded-xl px-4 text-sm font-bold ${done ? "bg-brand-500 text-white hover:bg-brand-600" : "text-ink-muted hover:bg-black/5"}`}>
          {next ? t(done ? "Next" : "Skip for now") : t("Go to my dashboard")}
          <ArrowRight className="h-4 w-4 rtl:rotate-180" />
        </Link>
      </nav>
    </div>
  );
}

type R = Awaited<ReturnType<typeof requireRestaurant>>["restaurant"];

async function OwnerOnly() {
  const t = await getT();
  return <p className="text-sm text-ink-muted">{t("Only the restaurant owner can do this step.")}</p>;
}

function InfoStep({ r, next }: { r: R; next: string }) {
  return <SetupInfoForm next={next} r={{ logoUrl: r.logoUrl ?? "", coverUrl: r.coverUrl ?? "", phone: r.phone ? formatPhone(r.phone) : "", address: r.address ?? "", area: r.area ?? "", city: r.city ?? "", description: r.description ?? "" }} />;
}

async function DeliveryStep({ r, next }: { r: R; next: string }) {
  const settings = await getSettings();
  const d = minorDigits(r.currency);
  const fmt = (c: number | null) => (c == null ? "" : (c / 10 ** d).toFixed(d));
  return (
    <OrderingForm
      next={next}
      submitLabel="Save and continue"
      agreementAccepted={!!r.agreementAcceptedAt}
      currencies={settings.supportedCurrencies}
      r={{ avgPrepMinutes: String(r.avgPrepMinutes), deliveryEnabled: r.deliveryEnabled, pickupEnabled: r.pickupEnabled, minOrder: fmt(r.minOrderCents), currency: r.currency, orderingEnabled: r.orderingEnabled, latitude: r.latitude, longitude: r.longitude, zones: normalizeZones(r.deliveryZones).map((z) => ({ maxKm: String(z.maxKm), fee: fmt(z.feeCents) })) }}
    />
  );
}

async function MenuStep({ restaurantId, currency }: { restaurantId: string; currency: string }) {
  const t = await getT();
  const count = await prisma.menuItem.count({ where: { restaurantId, archived: false } });
  return (
    <>
      {count > 0 && (
        <Alert tone="green" className="mb-4">
          {t("Your menu has {n} dishes. Import again anytime to add more or update prices.", { n: count })}
        </Alert>
      )}
      <MenuImporter photosAvailable={menuPhotoAvailable()} csv={<CsvImporter currency={currency} />} />
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-black/[0.03] p-3 text-sm">
        <span>{t("Prefer to add dishes one by one?")}</span>
        <Link href="/dashboard/menu/items/new" className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-black/10 bg-white px-3 font-bold hover:bg-black/5">
          <Plus className="h-4 w-4" />
          {t("Add a dish")}
        </Link>
      </div>
      <p className="mt-3 text-xs text-ink-muted">{t("Every dish needs a photo. Dishes without one stay as drafts that customers can't see.")}</p>
    </>
  );
}

async function NeedsMenu() {
  const t = await getT();
  return (
    <p className="text-sm">
      {t("Add your menu first.")}{" "}
      <Link href={setupHref("menu")} className="font-semibold text-brand-600">
        {t("Go to Your menu")}
      </Link>
    </p>
  );
}

async function PhotosStep({ restaurantId }: { restaurantId: string }) {
  const [items, library] = await Promise.all([
    prisma.menuItem.findMany({
      where: { restaurantId, archived: false },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, sku: true, name: true, images: { orderBy: [{ isMain: "desc" }, { sortOrder: "asc" }], select: { id: true, assetId: true, isMain: true, asset: { select: { thumbUrl: true, url: true } } } } },
    }),
    prisma.mediaAsset.findMany({ where: { restaurantId, kind: "IMAGE" }, orderBy: { createdAt: "desc" }, take: 600, select: { id: true, url: true, thumbUrl: true, originalName: true, _count: { select: { itemImages: true } } } }),
  ]);
  if (!items.length) return <NeedsMenu />;
  return (
    <BulkPhotos
      items={items.map((i) => ({ id: i.id, sku: i.sku, name: i.name, images: i.images.map((im) => ({ id: im.id, assetId: im.assetId, isMain: im.isMain, thumbUrl: im.asset.thumbUrl ?? im.asset.url })) }))}
      library={library.map((a) => ({ id: a.id, thumbUrl: a.thumbUrl ?? a.url, name: a.originalName, used: a._count.itemImages }))}
    />
  );
}

async function ReelStep({ restaurantId, live, restricted, next }: { restaurantId: string; live: boolean; restricted: boolean; next: string }) {
  const t = await getT();
  const items = await prisma.menuItem.findMany({ where: { restaurantId, archived: false }, orderBy: { name: "asc" }, select: { id: true, name: true, sku: true, priceCents: true, currency: true } });
  if (!items.length) return <NeedsMenu />;
  if (restricted) return <Alert tone="red">{t("New reels are restricted on your account until outstanding invoices are settled.")}</Alert>;
  return (
    <>
      <p className="mb-4 text-sm text-ink-muted">{t("Film one dish with your phone, held upright: 10 to 30 seconds is perfect. Pick the dish it shows, so customers can order it straight from the video.")}</p>
      <ReelUploader items={items.map((i) => ({ id: i.id, label: `${i.name} · ${formatMoney(i.priceCents, i.currency)}`, sku: i.sku }))} canPublish={live} stream={streamConfigured()} afterSave={next} />
    </>
  );
}

async function LiveStep({ r, checklist }: { r: R; checklist: Awaited<ReturnType<typeof onboardingChecklist>> }) {
  const t = await getT();
  const s = await getSettings();
  // Everything the flow needs, except the agreement, which is section 1 just above.
  const missing = checklist.filter((x) => PUBLISH_REQUIRED.includes(x.key) && x.key !== "agreement" && !x.done);
  const accepted = !!r.agreementAcceptedAt && r.agreementVersion === s.agreementVersion;
  return (
    <div className="space-y-6">
      <section>
        <h2 className="mb-2 font-extrabold">{t("1. Commission agreement")}</h2>
        {accepted ? (
          <Alert tone="green">{t("Accepted.")}</Alert>
        ) : (
          <>
            <div className="mb-4 max-h-72 overflow-y-auto rounded-xl border border-black/10 p-3 text-sm">
              <AgreementText platformName={s.platformName} rateBps={r.commissionRateBps ?? s.defaultCommissionRateBps} billableEvent={s.billableEvent} dueDays={s.invoiceDueDays} disputeDays={s.disputeWindowDays} graceDays={s.graceDays} version={s.agreementVersion} autoCompleteHours={s.autoCompleteHours} />
            </div>
            <AcceptAgreement />
          </>
        )}
      </section>
      <section>
        <h2 className="mb-2 font-extrabold">{t("2. Publish your restaurant")}</h2>
        {r.status === "ACTIVE" ? (
          <Alert tone="green">
            {t("Your profile is live.")}{" "}
            <Link href={`/r/${r.slug}`} className="font-semibold underline">
              {t("View it")}
            </Link>
          </Alert>
        ) : r.status === "PENDING_APPROVAL" ? (
          <Alert>{t("Your restaurant is waiting for approval by the numnum team. We'll notify you here.")}</Alert>
        ) : (
          <>
            {missing.length > 0 && (
              <ul className="mb-3 space-y-1 text-sm">
                {missing.map((m) => (
                  <li key={m.key}>
                    {t("Still needed:")}{" "}
                    <Link href={m.href} className="font-semibold text-brand-600">
                      {t(m.label)}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <p className="mb-3 text-sm text-ink-muted">{s.requireRestaurantApproval ? t("New restaurants are reviewed by our team (usually within one business day) before appearing to customers.") : t("Your profile appears to customers as soon as you publish.")}</p>
            <PublishButton disabled={missing.length > 0 || !accepted} />
          </>
        )}
      </section>
    </div>
  );
}
