"use client";

import { useRouter } from "next/navigation";
import { Moon, Sun } from "lucide-react";

export const ADMIN_THEME_COOKIE = "nn_admin_theme";

/** Switches the whole admin panel between dark (default) and light; remembered on this device. */
export function AdminThemeToggle({ dark }: { dark: boolean }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        document.cookie = `${ADMIN_THEME_COOKIE}=${dark ? "light" : "dark"}; path=/; max-age=31536000; samesite=lax`;
        router.refresh();
      }}
      className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-white/65 hover:bg-white/5"
      data-testid="admin-theme"
    >
      {dark ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
      {dark ? "Light mode" : "Dark mode"}
    </button>
  );
}
