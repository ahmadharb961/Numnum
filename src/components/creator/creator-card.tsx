import Link from "@/components/link";
import { BadgeCheck, Clapperboard, MapPin, UserRound, Users } from "lucide-react";
import type { ExploreCreator } from "@/server/explore-search";
import { compactNumber } from "@/lib/utils";
import { useT } from "@/i18n/client";

/** A food creator in search results, like the restaurant cards: banner, photo, name, bio, followers and reels. */
export function CreatorCard({ c }: { c: ExploreCreator }) {
  const t = useT();
  return (
    <Link prefetch href={`/c/${c.handle}`} className="card block min-w-0 overflow-hidden transition active:scale-[0.99]" data-testid="creator-result">
      <div className="relative aspect-[16/9] overflow-hidden bg-gradient-to-br from-brand-100 via-brand-200 to-[#ff8a3d]">
        {c.bannerUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.bannerUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          c.avatarUrl && (
            // No banner yet: a soft, blurred version of their photo.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.avatarUrl} alt="" className="h-full w-full scale-125 object-cover opacity-60 blur-2xl" loading="lazy" />
          )
        )}
        <span className="absolute end-3 top-3 inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-xs font-bold text-white backdrop-blur">
          <Clapperboard className="h-3.5 w-3.5" /> {t("Creator")}
        </span>
        <div className="absolute bottom-3 start-3 grid h-16 w-16 place-items-center overflow-hidden rounded-full border-[3px] border-white bg-brand-50 text-brand-500 shadow-lg">
          {c.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.avatarUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
          ) : (
            <UserRound className="h-7 w-7" />
          )}
        </div>
      </div>
      <div className="px-4 pb-4 pt-3">
        <div className="flex items-center gap-1.5 text-lg font-bold">
          <span className="truncate">{c.displayName}</span>
          {c.verified && <BadgeCheck className="h-5 w-5 shrink-0 text-sky-500" aria-label={t("Verified")} />}
        </div>
        <div className="truncate text-sm text-ink-muted" dir="ltr">
          @{c.handle}
        </div>
        {c.bio && <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{c.bio}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
          <span className="inline-flex items-center gap-1">
            <Users className="h-4 w-4" />
            <b className="tabular text-ink">{compactNumber(c.followerCount)}</b> {t("followers")}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clapperboard className="h-4 w-4" />
            {t(c.reelCount === 1 ? "{n} reel" : "{n} reels", { n: c.reelCount })}
          </span>
          {c.area && (
            <span className="inline-flex items-center gap-0.5">
              <MapPin className="h-4 w-4" />
              {c.area}
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
