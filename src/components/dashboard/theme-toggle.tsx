"use client";

import { useRouter } from "next/navigation";
import { Moon, Sun } from "lucide-react";
import { useT } from "@/i18n/client";

export const DASH_THEME_COOKIE = "nn_dash_theme";

/** Light (default) or dark for the whole restaurant dashboard; remembered on this device. */
export function DashThemeToggle({ dark }: { dark: boolean }) {
  const t = useT();
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        document.cookie = `${DASH_THEME_COOKIE}=${dark ? "light" : "dark"}; path=/; max-age=31536000; samesite=lax`;
        router.refresh();
      }}
      className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-ink-muted hover:bg-black/[0.04]"
      data-testid="dash-theme"
    >
      {dark ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
      {dark ? t("Light mode") : t("Dark mode")}
    </button>
  );
}
