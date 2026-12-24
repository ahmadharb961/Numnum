"use client";

import { useEffect, useState } from "react";
import { preloadMap } from "@/components/map-picker";
import Link from "@/components/link";
import { useKeepLoaded } from "@/components/link-warmer";
import { usePathname } from "next/navigation";
import { BarChart3, Bell, LineChart, ClipboardList, CreditCard, Film, Image as ImageIcon, LayoutGrid, Menu, MessageSquareText, Settings, ShieldCheck, SlidersHorizontal, Upload, Users, X, LogOut, ExternalLink, BadgePercent, Clapperboard, Contact, QrCode, Sparkles, Megaphone } from "lucide-react";
import { cn } from "@/lib/utils";
import { logoutAction } from "@/actions/auth";
import { LanguageSwitcher } from "@/components/language-switcher";
import { Logo } from "@/components/logo";
import { useT } from "@/i18n/client";
import { DashThemeToggle } from "@/components/dashboard/theme-toggle";

type NavItem = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; minRole?: "MANAGER" | "OWNER"; badge?: number };

export function DashboardNav({ restaurantName, slug, role, memberships, currentId, unread, pendingOrders, creatorTags = 0, dark = false }: { restaurantName: string; slug: string; role: "OWNER" | "MANAGER" | "STAFF"; memberships: { id: string; displayName: string }[]; currentId: string; unread: number; pendingOrders: number; creatorTags?: number; dark?: boolean }) {
  const t = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const rank = { STAFF: 1, MANAGER: 2, OWNER: 3 }[role];
  const groups: { title: string; items: NavItem[] }[] = [
    { title: "", items: [{ href: "/dashboard", label: "Overview", icon: BarChart3 }, { href: "/dashboard/orders", label: "Orders", icon: ClipboardList, badge: pendingOrders }, { href: "/dashboard/insights", label: "Insights", icon: LineChart, minRole: "MANAGER" }, { href: "/dashboard/customers", label: "Customers", icon: Contact, minRole: "MANAGER" }] },
    {
      title: "Menu",
      items: [
        { href: "/dashboard/menu", label: "Menu items", icon: LayoutGrid },
        { href: "/dashboard/customizations", label: "Customizations", icon: SlidersHorizontal, minRole: "MANAGER" },
        { href: "/dashboard/menu/import", label: "Import menu", icon: Upload, minRole: "MANAGER" },
        { href: "/dashboard/menu/photos", label: "Photos", icon: ImageIcon, minRole: "MANAGER" },
      ],
    },
    { title: "Content", items: [{ href: "/dashboard/reels", label: "Reels", icon: Film, minRole: "MANAGER" }, { href: "/dashboard/creator-reels", label: "Creator reels", icon: Clapperboard, minRole: "MANAGER", badge: creatorTags }, { href: "/dashboard/find-creators", label: "Find creators", icon: Sparkles, minRole: "MANAGER" }, { href: "/dashboard/deals", label: "Deals", icon: BadgePercent, minRole: "MANAGER" }, { href: "/dashboard/promote", label: "Promote", icon: Megaphone, minRole: "MANAGER" }, { href: "/dashboard/reviews", label: "Reviews", icon: MessageSquareText }, { href: "/dashboard/qr", label: "QR code", icon: QrCode }] },
    {
      title: "Account",
      items: [
        { href: "/dashboard/billing", label: "Billing & Commissions", icon: CreditCard, minRole: "OWNER" },
        { href: "/dashboard/settings", label: "Settings", icon: Settings, minRole: "MANAGER" },
        { href: "/dashboard/staff", label: "Staff", icon: Users, minRole: "OWNER" },
        { href: "/dashboard/verification", label: "Verification", icon: ShieldCheck, minRole: "OWNER" },
        { href: "/dashboard/notifications", label: "Notifications", icon: Bell, badge: unread },
      ],
    },
  ];
  // Every menu screen the person can open is ready before the menu is even opened.
  useKeepLoaded(groups.flatMap((g) => g.items.filter((i) => !i.minRole || rank >= { MANAGER: 2, OWNER: 3 }[i.minRole]).map((i) => i.href)));
  useEffect(preloadMap, []); // Settings shows the restaurant's spot on a map
  const isActive = (href: string) => (href === "/dashboard" ? pathname === href : pathname.startsWith(href) && !(href === "/dashboard/menu" && /\/menu\/(import|photos)/.test(pathname)));

  const content = (
    <div className="flex h-full flex-col">
      <div className="border-b border-black/5 p-4">
        <Link href="/" className="flex items-end gap-2 text-brand-600">
          <Logo className="h-9" /> <span className="whitespace-nowrap text-xs font-bold text-ink-muted">{t("for restaurants")}</span>
        </Link>
        {memberships.length > 1 ? (
          <form action="/dashboard/switch" method="post" className="mt-3">
            <select name="restaurantId" defaultValue={currentId} onChange={(e) => e.currentTarget.form?.requestSubmit()} className="input h-10">
              {memberships.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </form>
        ) : (
          <div className="mt-2 truncate text-sm font-semibold">{restaurantName}</div>
        )}
        <Link href={`/r/${slug}`} target="_blank" className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand-600">
          {t("View public profile")} <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
      <nav className="flex-1 overflow-y-auto p-3">
        {groups.map((g) => {
          const items = g.items.filter((i) => !i.minRole || rank >= { MANAGER: 2, OWNER: 3 }[i.minRole]);
          if (!items.length) return null;
          return (
            <div key={g.title} className="mb-3">
              {g.title && <div className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-ink-muted">{t(g.title)}</div>}
              {items.map((i) => (
                <Link key={i.href} href={i.href} onClick={() => setOpen(false)} className={cn("flex h-10 items-center gap-3 rounded-xl px-3 text-sm font-semibold transition", isActive(i.href) ? "bg-brand-50 text-brand-700" : "text-ink-soft hover:bg-black/[0.04]")}>
                  <i.icon className="h-[18px] w-[18px]" />
                  <span className="flex-1">{t(i.label)}</span>
                  {!!i.badge && <span className="grid h-5 min-w-[20px] place-items-center rounded-full bg-brand-500 px-1.5 text-[11px] font-bold text-white">{i.badge}</span>}
                </Link>
              ))}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-black/5 px-3 pt-3">
        <LanguageSwitcher className="w-full" />
      </div>
      <div className="border-t border-black/5 px-3 pt-3">
        <DashThemeToggle dark={dark} />
      </div>
      <form action={logoutAction} className="p-3 pt-0">
        <button className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-ink-muted hover:bg-black/[0.04]">
          <LogOut className="h-[18px] w-[18px]" /> {t("Log out")}
        </button>
      </form>
    </div>
  );

  return (
    <>
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-64 border-e border-black/5 bg-white lg:block">{content}</aside>
      <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-black/5 bg-white/95 px-4 backdrop-blur lg:hidden" style={{ paddingTop: "var(--safe-top)", height: "calc(3.5rem + var(--safe-top))" }}>
        <button onClick={() => setOpen(true)} className="-ms-2 grid h-10 w-10 place-items-center" aria-label={t("Open menu")}>
          <Menu className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1 truncate font-bold">{restaurantName}</div>
        <Link href="/dashboard/notifications" className="relative grid h-10 w-10 place-items-center" aria-label={t("Notifications")}>
          <Bell className="h-5 w-5" />
          {unread > 0 && <span className="absolute end-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-brand-500" />}
        </Link>
      </header>
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 start-0 w-72 animate-fade-in bg-white shadow-xl" style={{ paddingTop: "var(--safe-top)", paddingBottom: "var(--safe-bottom)" }}>
            <button onClick={() => setOpen(false)} className="absolute end-3 grid h-9 w-9 place-items-center rounded-full bg-black/5" style={{ top: "calc(var(--safe-top) + 12px)" }} aria-label={t("Close menu")}>
              <X className="h-5 w-5" />
            </button>
            {content}
          </div>
        </div>
      )}
    </>
  );
}
