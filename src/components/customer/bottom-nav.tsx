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

export function BottomNav() {
  const t = useT();
  const pathname = usePathname();
  // Each tab's screen loads fully in the background so tapping it is instant, but only once the
  // first reel is playing (or after a moment on other pages), so it never slows the first video
  // down. Checked again on every page change: screens already loaded aren't fetched again.
  const [feedReady, setFeedReady] = useState(false);
  useEffect(() => whenFeedReady(() => setFeedReady(true), 1500), []);
  useKeepLoaded(TAB_HREFS, feedReady);
  const { count } = useCart();
  const dark = pathname === "/" || pathname.startsWith("/reel/") || /^\/(r|c)\/[^/]+\/reels/.test(pathname);
  // The page background also colors any area iOS leaves around the app (e.g. below the nav).
  useEffect(() => {
    document.body.style.backgroundColor = dark ? "#000" : "";
    return () => {
      document.body.style.backgroundColor = "";
    };
  }, [dark]);
  return (
    <nav
      className={cn("hide-when-typing fixed inset-x-0 bottom-0 z-50 border-t backdrop-blur-xl lg:hidden", dark ? "border-white/10 bg-black/90 text-white" : "border-black/5 bg-white/95 text-ink")}
      style={{ paddingBottom: "var(--safe-bottom)" }}
      aria-label={t("Main")}
    >
      <ul className="mx-auto grid h-[var(--nav-h)] max-w-screen-sm grid-cols-5">
        {items.map(({ href, label, icon: Icon, match }) => {
          const active = match(pathname);
          return (
            <li key={href}>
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
                className={cn("relative flex h-full flex-col items-center justify-center gap-1 text-[11px] font-semibold transition", active ? (dark ? "text-white" : "text-brand-600") : dark ? "text-white/55" : "text-ink-muted")} aria-current={active ? "page" : undefined}>
                <span className="relative">
                  <Icon className={cn("h-6 w-6", active && "stroke-[2.4]")} />
                  {href === "/cart" && count > 0 && (
                    <span className="absolute -end-2.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand-500 px-1 text-[10px] font-bold text-white">{count > 99 ? "99+" : count}</span>
                  )}
                </span>
                {t(label)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
