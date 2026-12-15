"use client";

import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useLocale } from "@/i18n/client";

/**
 * A date box whose date is drawn by us, centred both ways on every phone. The phone's own date
 * input lies invisibly on top, so tapping still opens the native date picker (iOS draws the date
 * inside its own input off-centre, whatever the styling).
 */
export function DateField({ name, defaultValue, max, min, className }: { name: string; defaultValue: string; max?: string; min?: string; className?: string }) {
  const [value, setValue] = useState(defaultValue);
  const input = useRef<HTMLInputElement>(null);
  const locale = useLocale();
  const shown = value ? new Date(`${value}T00:00:00Z`).toLocaleDateString(locale === "ar" ? "ar-LB" : "en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
  return (
    <div className={cn("relative mt-1 flex h-10 items-center justify-center rounded-xl border border-black/10 bg-white px-2 text-sm font-semibold text-ink focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-500/15", className)}>
      <span className="truncate" aria-hidden>
        {shown}
      </span>
      <input
        ref={input}
        type="date"
        name={name}
        value={value}
        max={max}
        min={min}
        onChange={(e) => setValue(e.target.value)}
        onClick={() => input.current?.showPicker?.()}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </div>
  );
}
