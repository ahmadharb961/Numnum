"use client";

import { useEffect, useState } from "react";
import { useKeepLoaded } from "@/components/link-warmer";
import Link from "@/components/link";
import { usePathname } from "next/navigation";
import { whenFeedReady } from "@/lib/feed-ready";
import { Compass, Home, ShoppingBag, Store, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { useCart } from "./cart";
import { useT } from "@/i18n/client";

const items = [
  { href: "/", label: "Home", icon: Home, match: (p: string) => p === "/" || p.startsWith("/reel/") },
  { href: "/explore", label: "Explore", icon: Compass, match: (p: string) => p.startsWith("/explore") || p.startsWith("/category") },
  { href: "/restaurants", label: "Restaurants", icon: Store, match: (p: string) => p.startsWith("/restaurants") || p.startsWith("/r/") },
  { href: "/cart", label: "Cart", icon: ShoppingBag, match: (p: string) => p.startsWith("/cart") || p.startsWith("/checkout") },
  // Saved items live inside Account (and in the desktop sidebar).
  { href: "/account", label: "Account", icon: User, match: (p: string) => p.startsWith("/account") || p.startsWith("/saved") || p.startsWith("/order/") },
];
const TAB_HREFS = items.map((i) => i.href);

export function BottomNav({ warmImages = [] }: { warmImages?: string[] }) {
  const t = useT();
  const pathname = usePathname();
  // Each tab's screen loads fully in the background so tapping it is instant, but only once the
  // first reel is playing (or after a moment on other pages), so it never slows the first video
  // down. Checked again on every page change: screens already loaded aren't fetched again.
  const [feedReady, setFeedReady] = useState(false);
  useEffect(() => whenFeedReady(() => setFeedReady(true), 1500), []);
  useKeepLoaded(TAB_HREFS, feedReady);
  // The category pictures (Restaurants, Explore) load in the background too, once the first reel
  // plays, so those tabs show them the moment they open.
  const warmKey = warmImages.join("\n");
  useEffect(() => {
    if (!feedReady || !warmKey) return;
    for (const src of warmKey.split("\n")) {
      const img = new Image();
      img.decoding = "async";
      img.src = src;
      void img.decode?.().catch(() => {});
    }
  }, [feedReady, warmKey]);
  const { count } = useCart();
  const dark = pathname === "/" || pathname.startsWith("/reel/") || /^\/(r|c)\/[^/]+\/reels/.test(pathname);
  // The page background also colors any area iOS leaves around the app (e.g. below the nav).
  useEffect(() => {
    document.body.style.backgroundColor = dark ? "#000" : "";
    return () => {
      document.body.style.backgroundColor = "";
    };
  }, [dark]);
  const activeIndex = items.findIndex((i) => i.match(pathname));
  return (
    // A floating glass pill (like iOS apps now): lifted off the bottom edge, the page shows through
    // it blurred, and a bubble slides to the tab you're on. It stays inside the space the pages
    // already leave for it (--nav-h + the phone's safe area), so nothing is covered.
    <nav
      className={cn("hide-when-typing pointer-events-none fixed inset-x-0 bottom-0 z-50 px-3 lg:hidden", dark ? "text-white" : "text-ink")}
      style={{ paddingBottom: "max(6px, calc(var(--safe-bottom) - 6px))" }}
      aria-label={t("Main")}
    >
      <ul
        className={cn(
          "pointer-events-auto relative mx-auto grid h-[58px] max-w-[520px] grid-cols-5 rounded-full border p-1 backdrop-blur-xl backdrop-saturate-[1.8]",
          dark
            ? "border-white/15 bg-neutral-800/40 shadow-[0_8px_32px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.12)]"
            : "border-white/60 bg-white/55 shadow-[0_8px_32px_rgba(22,18,15,0.16),inset_0_1px_0_rgba(255,255,255,0.9)]",
        )}
      >
        {/* The bubble behind the current tab: slides from tab to tab. */}
        {activeIndex >= 0 && (
          <span
            aria-hidden
            className={cn(
              "absolute inset-y-1 w-[calc((100%-8px)/5)] rounded-full transition-[inset-inline-start] duration-300 ease-[cubic-bezier(0.3,1.3,0.5,1)]",
              dark ? "bg-white/20" : "bg-black/[0.07]",
            )}
            style={{ insetInlineStart: `calc(4px + ${activeIndex} * (100% - 8px) / 5)` }}
          />
        )}
        {items.map(({ href, label, icon: Icon, match }) => {
          const active = match(pathname);
          return (
            <li key={href} className="relative">
              <Link
                href={href}
                prefetch={false}
                onClick={(e) => {
                  // Already on Home: tapping Home refreshes the reels instead of reopening the page.
                  if (href === "/" && pathname === "/") {
                    e.preventDefault();
                    window.dispatchEvent(new Event("nn:home-tap"));
                  }
                }}
                data-testid={href === "/" ? "tab-home" : undefined}
                className={cn(
                  "flex h-full flex-col items-center justify-center gap-0.5 rounded-full text-[10.5px] font-semibold transition active:scale-95",
                  active ? (dark ? "text-white" : "text-brand-600") : dark ? "text-white/60" : "text-ink-muted",
                )}
                aria-current={active ? "page" : undefined}
              >
                <span className="relative">
                  <Icon className={cn("h-[22px] w-[22px]", active && "stroke-[2.4]")} />
                  {href === "/cart" && count > 0 && (
                    <span className="absolute -end-2.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand-500 px-1 text-[10px] font-bold text-white ring-2 ring-white/80">{count > 99 ? "99+" : count}</span>
                  )}
                </span>
                <span className={cn(active && "font-bold")}>{t(label)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
