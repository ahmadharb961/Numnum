import type { Metadata } from "next";
import { BlockedNotice } from "@/components/customer/blocked-notice";
import { restaurantBlockFor } from "@/server/blocks";
import { notFound } from "next/navigation";
import Link from "@/components/link";
import { BackButton } from "@/components/back-button";
import { BadgeCheck, BadgePercent, Bike, CalendarClock, Clapperboard, Clock, ConciergeBell, Globe, MapPin, Phone, PlayCircle, Share2, ShoppingBag, Star, Users } from "lucide-react";
import { getPublicRestaurant } from "@/server/restaurant-public";
import { ownerKey } from "@/server/engagement";
import { prisma } from "@/server/db";
import { FollowButton, FollowerCount, ProfileTabs, SaveToggle, ShareButton } from "@/components/customer/restaurant-profile";
import { VerifiedBadge, Stars, Badge, EmptyState } from "@/components/ui/misc";
import { DAYS, DAY_LABELS, isOpenAt, type OpeningHours } from "@/lib/hours";
import { formatPhone, isLebaneseMobile, realPhone } from "@/lib/phone";
import { FacebookIcon, InstagramIcon, TikTokIcon, WhatsAppIcon } from "@/components/brand-icons";
import { compactNumber, formatDate, placeLabel } from "@/lib/utils";
import { evidenceLabel } from "@/server/reviews";
import { ReportButton } from "@/components/customer/report-button";
import { customerLocation } from "@/server/location";
import { formatKm, normalizeZones, quoteDelivery } from "@/lib/geo";
import { formatMoney } from "@/lib/money";
import { DeliverToButton } from "@/components/customer/location-picker";
import { RestaurantViewTracker } from "@/components/customer/item-view-tracker";
import { getLocale, getT } from "@/i18n/server";
import { getCurrentUser } from "@/server/auth";
import { followedRestaurantIds } from "@/server/follows";
import { viewerSelf } from "@/server/reel-flags";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const data = await getPublicRestaurant((await params).slug);
  if (!data) return { title: (await getT())("Restaurant not found") };
  const r = data.restaurant;
  const description = r.description?.slice(0, 160) || `Watch reels and order from ${r.displayName} with cash on delivery.`;
  return {
    title: `${r.displayName}${r.area ? ` · ${r.area}` : ""}`,
    description,
    alternates: { canonical: `/r/${r.slug}` },
    openGraph: { title: r.displayName, description, siteName: "numnum", images: [{ url: `/og/restaurant/${r.slug}.jpg`, width: 1200, height: 630, alt: r.displayName }] },
    twitter: { card: "summary_large_image", title: r.displayName, description, images: [`/og/restaurant/${r.slug}.jpg`] },
  };
}

export default async function RestaurantPage({ params }: { params: Promise<{ slug: string }> }) {
  const t = await getT();
  const lang = await getLocale();
  const data = await getPublicRestaurant((await params).slug);
  if (!data) notFound();
  const { restaurant: r, sections, reels, reviews, subRatings, deals } = data;
  const [blocked, saved, loc, { following, own }] = await Promise.all([
    restaurantBlockFor(r.id),
    ownerKey().then((key) => (key ? prisma.savedItem.findUnique({ where: { ownerKey_type_refId: { ownerKey: key, type: "RESTAURANT", refId: r.id } } }).then(Boolean) : false)),
    customerLocation(),
    getCurrentUser().then(async (me) => (me ? { following: (await followedRestaurantIds(me.id, [r.id])).has(r.id), own: (await viewerSelf(me.id)).restaurantIds.has(r.id) } : { following: false, own: false })),
  ]);
  if (blocked) return <BlockedNotice blockId={blocked.id} name={r.displayName} />;
  const dq = loc ? quoteDelivery(r, loc) : null;
  const hours = (r.openingHours ?? {}) as OpeningHours;
  const open = isOpenAt(hours);
  // Offline from the dashboard counts as closed, so customers see it straight away.
  const closed = !r.orderingEnabled || open === false;
  const social = (r.socialLinks ?? {}) as Record<string, string>;
  const mapsHref = r.mapsUrl || (r.latitude && r.longitude ? `https://maps.google.com/?q=${r.latitude},${r.longitude}` : r.address ? `https://maps.google.com/?q=${encodeURIComponent(`${r.displayName} ${r.address}`)}` : null);

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Restaurant",
    name: r.displayName,
    description: r.description ?? undefined,
    image: r.coverUrl || r.logoUrl || undefined,
    servesCuisine: r.cuisine ?? undefined,
    address: r.address ? { "@type": "PostalAddress", streetAddress: r.address, addressLocality: r.city ?? r.area ?? undefined, addressCountry: "LB" } : undefined,
    aggregateRating: r.ratingCount ? { "@type": "AggregateRating", ratingValue: r.ratingAvg.toFixed(1), reviewCount: r.ratingCount } : undefined,
    telephone: realPhone(r.phone) ? `+${r.phone}` : undefined,
  };

  const prep = r.avgPrepMinutes || 20;
  const card = "rounded-2xl bg-white shadow-[0_1px_2px_rgba(22,18,15,0.05),0_6px_20px_rgba(22,18,15,0.05)]";
  // The green pill beside "Delivering to": time, distance and fee to the customer's spot.
  const deliveryPill = !r.deliveryEnabled || !dq
    ? null
    : dq.deliverable
      ? { ok: true, top: t("{a}–{b} min", { a: prep + 15, b: prep + 25 }), sub: `${formatKm(dq.km, lang)} · ${dq.feeCents ? formatMoney(dq.feeCents, r.currency) : t("free delivery")}` }
      : dq.reason === "out_of_range"
        ? { ok: false, top: t("Too far"), sub: t("up to {max}", { max: formatKm(dq.maxKm, lang) }) }
        : null;

  // WhatsApp: the number set in settings, else the restaurant phone when it's a mobile.
  const phone = realPhone(r.phone);
  const wa = social.whatsapp || (phone && isLebaneseMobile(phone) ? phone : null);
  const contacts: { label: string; sub?: string; href: string; icon: React.ReactNode; bg: string; external?: boolean }[] = [
    ...(phone ? [{ label: t("Call"), sub: formatPhone(phone).replace(/^\+961\s*/, ""), href: `tel:+${phone}`, icon: <Phone className="h-[18px] w-[18px]" />, bg: "bg-ink" }] : []),
    ...(wa ? [{ label: "WhatsApp", sub: formatPhone(wa).replace(/^\+961\s*/, ""), href: `https://wa.me/${wa}`, icon: <WhatsAppIcon className="h-5 w-5" />, bg: "bg-[#25D366]", external: true }] : []),
    ...(mapsHref ? [{ label: "Google Maps", sub: t("Directions"), href: mapsHref, icon: <MapPin className="h-[18px] w-[18px]" />, bg: "bg-[#1A73E8]", external: true }] : []),
    ...(social.instagram ? [{ label: "Instagram", href: social.instagram, icon: <InstagramIcon className="h-5 w-5" />, bg: "bg-gradient-to-tr from-[#F58529] via-[#DD2A7B] to-[#8134AF]", external: true }] : []),
    ...(social.tiktok ? [{ label: "TikTok", href: social.tiktok, icon: <TikTokIcon className="h-5 w-5" />, bg: "bg-black", external: true }] : []),
    ...(social.facebook ? [{ label: "Facebook", href: social.facebook, icon: <FacebookIcon className="h-5 w-5" />, bg: "bg-[#1877F2]", external: true }] : []),
    ...(social.website ? [{ label: t("Website"), href: social.website, icon: <Globe className="h-[18px] w-[18px]" />, bg: "bg-brand-500", external: true }] : []),
  ];

  const about = (
    <div className="space-y-4 pb-4">
      {r.description && <p className={`${card} p-4 text-[15px] leading-relaxed text-ink-soft`}>{r.description}</p>}
      {Object.keys(hours).length > 0 && (
        <div className={`${card} p-4`}>
          <h3 className="mb-2 flex items-center gap-2 font-extrabold">
            <Clock className="h-4 w-4 text-brand-500" /> {t("Opening hours")}
          </h3>
          <table className="w-full text-sm">
            <tbody>
              {DAYS.map((d) => (
                <tr key={d}>
                  <td className="py-1 text-ink-muted">{t(DAY_LABELS[d])}</td>
                  <td className="py-1 text-end tabular">{hours[d]?.length ? hours[d]!.map((sl) => (sl.open === sl.close ? t("Open 24 hours") : `${sl.open}–${sl.close}`)).join(", ") : t("Closed")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className={`${card} space-y-3 p-4 text-sm`}>
        <h3 className="flex items-center gap-2 font-extrabold">
          <MapPin className="h-4 w-4 text-brand-500" /> {t("Location")}
        </h3>
        {r.address && <p>{r.address}</p>}
        {r.deliveryEnabled && normalizeZones(r.deliveryZones).length > 0 && (
          <p className="text-ink-muted">
            {t("Delivery")}: {normalizeZones(r.deliveryZones).map((z) => `${t("up to {km}", { km: formatKm(z.maxKm, lang) })} ${z.feeCents ? formatMoney(z.feeCents, r.currency) : t("free")}`).join(" · ")}
          </p>
        )}
      </div>
      {contacts.length > 0 && (
        <div className={`${card} p-4`}>
          <h3 className="mb-3 flex items-center gap-2 font-extrabold">
            <Phone className="h-4 w-4 text-brand-500" /> {t("Contact")}
          </h3>
          <div className="grid grid-cols-2 gap-2.5">
            {contacts.map((c) => (
              <a key={c.label} href={c.href} target={c.external ? "_blank" : undefined} rel={c.external ? "noopener noreferrer nofollow" : undefined} className="flex h-14 items-center gap-2.5 rounded-xl border border-black/[0.07] bg-white px-2.5 transition active:scale-[0.98] hover:bg-black/[0.02]">
                <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg text-white ${c.bg}`}>{c.icon}</span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-bold">{c.label}</span>
                  {c.sub && <span className="block truncate text-[11px] text-ink-muted tabular">{c.sub}</span>}
                </span>
              </a>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col items-center gap-2 pt-2 text-center text-xs text-ink-muted">
        <p className="max-w-xs text-balance">
          <BadgeCheck className="me-1 inline h-3.5 w-3.5 align-[-2px]" />
          {t("The verified badge confirms business identity, not food quality.")}
        </p>
        <ReportButton targetType="RESTAURANT" targetId={r.id} label={t("Report this restaurant")} block={{ target: { restaurantId: r.id }, name: r.displayName }} />
      </div>
    </div>
  );

  const reviewsTab = (
    <section className="pb-4" id="reviews-list">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-extrabold">{t("Restaurant reviews")}</h2>
        <Link href={`/r/${r.slug}/review`} className="text-sm font-semibold text-brand-600">
          {t("Write a review")}
        </Link>
      </div>
      {r.ratingCount > 0 && (
        <div className={`mt-3 ${card} p-4`}>
          <div className="flex items-center gap-3">
            <span className="text-4xl font-extrabold">{r.ratingAvg.toFixed(1)}</span>
            <div>
              <Stars value={r.ratingAvg} />
              <div className="text-xs text-ink-muted">{t("{n} reviews", { n: r.ratingCount })}</div>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
            {(
              [
                ["Food quality", subRatings.foodQuality],
                ["Service", subRatings.service],
                ["Value", subRatings.value],
                ["Delivery", subRatings.delivery],
              ] as const
            )
              .filter(([, v]) => v)
              .map(([l, v]) => (
                <div key={l} className="flex justify-between">
                  <span className="text-ink-muted">{t(l)}</span>
                  <span className="font-semibold">{v!.toFixed(1)}</span>
                </div>
              ))}
          </div>
        </div>
      )}
      <ul className="mt-3 space-y-3">
        {reviews.map((rv) => (
          <li key={rv.id} className={`${card} p-4`}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold">{rv.userName}</span>
              <span className="text-xs text-ink-muted">{formatDate(rv.createdAt, undefined, lang)}</span>
            </div>
            <div className="mt-0.5 flex items-center gap-2">
              <Stars value={rv.rating} size={13} />
              {evidenceLabel(rv.evidence) && <Badge tone="green">{evidenceLabel(rv.evidence)}</Badge>}
            </div>
            {rv.body && <p className="mt-2 text-sm text-ink-soft">{rv.body}</p>}
            {rv.reply && (
              <div className="mt-3 rounded-xl bg-cream px-3 py-2 text-sm">
                <div className="text-xs font-bold text-ink-soft">{t("Reply from {name}", { name: r.displayName })}</div>
                <p className="mt-0.5 text-ink-soft">{rv.reply}</p>
              </div>
            )}
            <div className="mt-2 text-end">
              <ReportButton targetType="RESTAURANT_REVIEW" targetId={rv.id} block={{ target: { reviewId: rv.id, reviewType: "RESTAURANT" }, name: rv.userName }} />
            </div>
          </li>
        ))}
        {!reviews.length && <EmptyState icon={<Star />} title={t("No reviews yet")} body={t("Your review helps other food lovers.")} />}
      </ul>
    </section>
  );

  const stats: { icon: React.ReactNode; value: React.ReactNode; label: string; href?: string; accent?: boolean }[] = [
    { icon: <Star className="h-6 w-6 fill-brand-500 text-brand-500" />, value: r.ratingCount ? r.ratingAvg.toFixed(1) : "–", label: r.ratingCount ? `(${t(r.ratingCount === 1 ? "{n} review" : "{n} reviews", { n: r.ratingCount })})` : t("New"), href: "#reviews" },
    { icon: <PlayCircle className="h-6 w-6 text-brand-500" />, value: compactNumber(r.totalReelViews), label: t("reel views"), href: "#reels" },
    { icon: <ConciergeBell className="h-6 w-6 text-brand-500" />, value: compactNumber(r._count.menuItems), label: t("menu items"), href: "#menu" },
    { icon: <Clapperboard className="h-6 w-6 text-brand-500" />, value: compactNumber(r._count.reels), label: t("reels"), href: "#reels" },
    { icon: <Users className="h-6 w-6 text-brand-500" />, value: <FollowerCount restaurantId={r.id} initial={following} initialCount={r.followerCount} />, label: t("followers"), accent: true },
  ];

  return (
    <main className="profile-desktop pb-nav lg:mx-auto lg:max-w-4xl lg:px-8 lg:pt-6">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <RestaurantViewTracker restaurantId={r.id} />
      {/* Cover photo with a soft curved bottom edge */}
      <div className="relative h-60 sm:h-72 lg:h-80">
        <div className="absolute inset-0 overflow-hidden bg-gradient-to-br from-brand-200 to-brand-400 [clip-path:ellipse(135%_100%_at_50%_0%)] lg:rounded-t-3xl">
          {r.coverUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.coverUrl} alt="" className="h-full w-full object-cover" />
          )}
        </div>
        <div className="absolute inset-x-0 top-0 flex items-center justify-between px-4" style={{ paddingTop: "calc(var(--safe-top) + 10px)" }}>
          {/* Back to where they came from (the reel they were watching), or Restaurants if opened directly. */}
          <BackButton fallback="/restaurants" className="grid h-11 w-11 place-items-center rounded-full bg-white/95 text-ink shadow-md backdrop-blur active:scale-90" />
          <div className="flex gap-2.5">
            <SaveToggle heart type="RESTAURANT" refId={r.id} initial={saved} className="grid h-11 w-11 place-items-center rounded-full bg-white/95 shadow-md backdrop-blur active:scale-90" />
            <ShareButton title={r.displayName} message={t("{name} on numnum: watch their reels and order", { name: r.displayName })} path={`/r/${r.slug}`} qr={{ name: r.displayName, logoUrl: r.logoUrl, slug: r.slug }} className="grid h-11 w-11 place-items-center rounded-full bg-white/95 text-ink shadow-md backdrop-blur">
              <Share2 className="h-5 w-5" />
            </ShareButton>
          </div>
        </div>
      </div>

      <div className="container-app">
        <div className="relative z-10 -mt-[72px] h-[104px] w-[104px] overflow-hidden rounded-[28px] border-4 border-white bg-white shadow-lg">
          {r.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.logoUrl} alt={`${r.displayName} logo`} className="h-full w-full object-cover" />
          ) : (
            <div className="grid h-full place-items-center bg-brand-500 text-4xl font-black text-white">{r.displayName[0]}</div>
          )}
        </div>
        <div className="mt-3 flex items-start justify-between gap-3">
          {/* The tick is glued to the last word: never alone on a line of its own. */}
          <h1 className="min-w-0 break-words text-[28px] font-black leading-tight tracking-tight">
            {(() => {
              const words = r.displayName.trim().split(/\s+/);
              const last = words.pop() ?? "";
              return (
                <>
                  {words.length > 0 && `${words.join(" ")} `}
                  <span className="whitespace-nowrap">
                    {last}
                    {r.verificationStatus === "APPROVED" && <VerifiedBadge className="ms-1.5 inline-flex align-[-3px] [&_svg]:h-6 [&_svg]:w-6" />}
                  </span>
                </>
              );
            })()}
          </h1>
          {/* Your own restaurant: nothing to follow. */}
          {!own && <FollowButton restaurantId={r.id} initial={following} initialCount={r.followerCount} showCount={false} large className="shrink-0" />}
        </div>
        {(r.cuisine || r.area || r.city) && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-ink-muted" data-testid="restaurant-meta">
            {r.cuisine && <span>{r.cuisine}</span>}
            {r.cuisine && (r.area || r.city) && <span aria-hidden>•</span>}
            {(r.area || r.city) && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-4 w-4" /> {placeLabel(r.area, r.city)}
              </span>
            )}
            {closed && <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-extrabold text-white">{t("Closed now")}</span>}
          </div>
        )}
        {r.description && <p className="mt-2 line-clamp-2 text-[15px] text-ink-soft">{r.description}</p>}
        {closed && (
          <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" data-testid="restaurant-closed">
            <b>{t("Closed now")}</b> · {t("{name} isn't taking orders right now. You can still browse the menu.", { name: r.displayName })}
          </div>
        )}

        {/* Stats */}
        <div className="mt-4 grid grid-cols-5 divide-x divide-brand-100 rounded-2xl bg-brand-50/70 py-3.5 ring-1 ring-brand-100 rtl:divide-x-reverse" data-testid="restaurant-stats">
          {stats.map((st) => {
            const body = (
              <>
                {st.icon}
                <span className="tabular text-xl font-black leading-none sm:text-2xl">{st.value}</span>
                <span className={`text-[11px] leading-tight sm:text-xs ${st.accent ? "font-semibold text-brand-600" : "text-ink-muted"}`}>{st.label}</span>
              </>
            );
            return st.href ? (
              <a key={st.label} href={st.href} className="flex min-w-0 flex-col items-center gap-1 px-0.5 text-center">
                {body}
              </a>
            ) : (
              <div key={st.label} className="flex min-w-0 flex-col items-center gap-1 px-0.5 text-center">
                {body}
              </div>
            );
          })}
        </div>

        {/* Pick up · Delivering to · time, distance and fee */}
        {(r.deliveryEnabled || r.pickupEnabled) && (
          <div className={`mt-3 ${card} flex items-center gap-2 p-2.5`} data-testid="restaurant-fulfillment">
            {r.pickupEnabled && (
              <div className={`flex shrink-0 items-center gap-1.5 ${r.deliveryEnabled ? "border-e border-black/5 pe-2" : "flex-1"}`}>
                {/* On narrow phones the icon gives its room to the delivery spot's name. */}
                <span className={`${r.deliveryEnabled ? "hidden min-[400px]:grid" : "grid"} h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-500`}>
                  <ShoppingBag className="h-[18px] w-[18px]" />
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-extrabold leading-tight">{t("Pick up")}</span>
                  <span className="block whitespace-nowrap text-[11px] text-ink-muted">{t("Ready in {n} min", { n: prep })}</span>
                </span>
              </div>
            )}
            {r.deliveryEnabled ? (
              <>
                <DeliverToButton label={loc?.label ?? null} compact />
                {deliveryPill && (
                  <span className={`shrink-0 rounded-xl px-2 py-1 text-end ${deliveryPill.ok ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`} data-testid="delivery-pill">
                    <span className="flex items-center justify-end gap-1 whitespace-nowrap text-[13px] font-extrabold leading-tight">
                      <Bike className="h-3.5 w-3.5" /> {deliveryPill.top}
                    </span>
                    <span className="block whitespace-nowrap text-[11px] font-semibold">{deliveryPill.sub}</span>
                  </span>
                )}
              </>
            ) : (
              <span className="text-sm font-semibold text-ink-muted">{t("Pickup only")}</span>
            )}
          </div>
        )}
        {!r.orderingEnabled && <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">{t("Not taking online orders right now")}</p>}
        {r.orderingEnabled && sections.some((s) => s.items.some((i) => i.preorderHours)) && (
          <p className="mt-3 flex items-center gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900" data-testid="takes-preorders">
            <CalendarClock className="h-4 w-4 shrink-0" /> {t("Also takes pre-orders: dishes marked Pre-order are delivered at a time you pick.")}
          </p>
        )}

      </div>

      <div className="mt-4">
        {deals.length > 0 && (
          <div className="mx-4 mb-3 rounded-2xl bg-emerald-50 p-3 ring-1 ring-emerald-100 lg:mx-0" data-testid="restaurant-deals">
            <div className="mb-1 flex items-center gap-1.5 text-sm font-extrabold text-emerald-800">
              <BadgePercent className="h-4 w-4" /> {t("Deals")}
            </div>
            <ul className="space-y-0.5 text-sm text-emerald-900">
              {deals.map((d, i) => (
                <li key={i}>
                  {t(d.k, d.v)}
                  {d.endsAt && <span className="text-emerald-700/80"> · {t("until {date}", { date: formatDate(d.endsAt, { dateStyle: "medium" }, lang) })}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <ProfileTabs slug={r.slug} sections={sections} reels={reels} orderingEnabled={r.orderingEnabled} about={about} reviews={reviewsTab} />
      </div>
    </main>
  );
}
