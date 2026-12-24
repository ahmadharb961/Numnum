"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { useT } from "@/i18n/client";

// Two records of this tab's numnum pages, kept in step with navigation:
// - RAW: the browser's own history, in order (a page is pushed, going back pops it).
// - PATH: the way back, without loops. Coming back to a page already on it (a link to the list
//   you came from, the app's own "All notifications" button) cuts the path back to that page,
//   so Back never bounces between two pages.
// Back goes to the page before this one on PATH: with the browser's back when that is also the
// browser's previous page (keeps scroll position), otherwise by opening it. With nothing before,
// it opens the screen's fallback (opened from a shared link, a notification, the app's start).
const RAW = "nn_raw";
const PATH = "nn_stack";
const MAX = 50;
let popAt = 0; // when the browser last went back/forward (set just before the new page renders)
let started = false;

function read(key: string): string[] {
  try {
    const s = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(s) ? s.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function write(key: string, s: string[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(s.slice(-MAX)));
  } catch {
    // storage unavailable (private mode): back buttons fall back to their default page
  }
}

/** The path after arriving on `pathname`: cut back to it if it's already there, else added. */
export function nextPath(path: string[], pathname: string): string[] {
  const i = path.lastIndexOf(pathname);
  return i >= 0 ? path.slice(0, i + 1) : [...path, pathname];
}

/** Keeps both records in step with navigation. Mounted once, in the root layout. */
export function NavHistory() {
  const pathname = usePathname();
  useEffect(() => {
    const onPop = () => (popAt = Date.now());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    let raw = read(RAW);
    let path = read(PATH);
    const top = raw[raw.length - 1];
    if (!started) {
      started = true;
      // A fresh tab or app start begins here; a reload of the same page keeps its records.
      if (top !== pathname) {
        raw = [pathname];
        path = [pathname];
      }
    } else if (top !== pathname) {
      if (Date.now() - popAt < 2000 && raw[raw.length - 2] === pathname) raw.pop(); // browser back
      else raw.push(pathname);
      path = nextPath(path, pathname);
    }
    popAt = 0;
    write(RAW, raw);
    write(PATH, path);
  }, [pathname]);
  return null;
}

/** The numnum page before this one on the way back, if any. */
export function previousPage(): string | null {
  const s = read(PATH);
  return s.length > 1 ? s[s.length - 2] : null;
}

/** Back to the previous numnum page, or to `fallback` when there's none. */
export function goBack(router: { back: () => void; push: (href: string) => void }, fallback = "/") {
  const here = typeof window === "undefined" ? "" : window.location.pathname;
  let prev = previousPage();
  // Never back "down" into a page below this one: that's the page we came up from, and returning to
  // it would bounce between the two forever.
  if (prev && here && (prev === here || prev.startsWith(here + "/"))) prev = null;
  if (!prev) return router.push(fallback);
  const raw = read(RAW);
  if (raw[raw.length - 2] === prev) router.back();
  else router.push(prev);
}

/**
 * Back that can never loop: to the previous numnum page unless that page sits below this one (a
 * detail page you came up from), else one level up. Coming up from a detail page and pressing Back
 * again therefore keeps going up instead of returning to the detail page.
 */
export function goUp(router: { back: () => void; push: (href: string) => void }, pathname: string, parent: string) {
  const prev = previousPage();
  const raw = read(RAW);
  const target = prev && prev !== pathname && !prev.startsWith(pathname + "/") ? prev : parent;
  if (raw[raw.length - 2] === target) router.back();
  else router.push(target);
}

export function BackButton({ fallback = "/", className = "-ms-2 grid h-10 w-10 place-items-center rounded-full hover:bg-black/5" }: { fallback?: string; className?: string }) {
  const t = useT();
  const router = useRouter();
  return (
    <button onClick={() => goBack(router, fallback)} className={className} aria-label={t("Back")} data-testid="back-button">
      <ChevronLeft className="rtl:-scale-x-100 h-6 w-6" />
    </button>
  );
}
