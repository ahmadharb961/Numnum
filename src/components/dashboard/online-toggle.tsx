"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setOnlineAction } from "@/actions/restaurant";
import { useT } from "@/i18n/client";
import { cn } from "@/lib/utils";

/**
 * The restaurant's Online / Offline switch, always at the top of the dashboard.
 * Online: customers can order. Offline: the menu stays visible but nobody can order.
 * Staff (not manager) see the state but can't change it.
 */
export function OnlineToggle({ online: initial, canChange }: { online: boolean; canChange: boolean }) {
  const t = useT();
  const router = useRouter();
  const [online, setOnline] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function change(next: boolean) {
    setConfirming(false);
    setError(null);
    setOnline(next);
    start(async () => {
      const res = await setOnlineAction(next);
      if (!res.ok) {
        setOnline(!next);
        setError(t(res.error));
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="relative">
      <button
        type="button"
        role="switch"
        aria-checked={online}
        disabled={!canChange || pending}
        onClick={() => (online ? setConfirming(true) : change(true))}
        data-testid="online-toggle"
        className={cn(
          "flex h-11 items-center gap-2.5 rounded-full border-2 py-1 pe-1.5 ps-4 text-sm font-extrabold shadow-sm transition active:scale-[0.98] disabled:cursor-default",
          online ? "border-emerald-600 bg-emerald-50 text-emerald-800" : "border-red-500 bg-red-50 text-red-700",
          pending && "opacity-70",
        )}
      >
        <span className="relative flex h-2.5 w-2.5">
          {online && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" />}
          <span className={cn("relative inline-flex h-2.5 w-2.5 rounded-full", online ? "bg-emerald-600" : "bg-red-500")} />
        </span>
        <span className="flex flex-col items-start leading-tight">
          <span>{online ? t("Online") : t("Offline")}</span>
          <span className="text-[11px] font-semibold opacity-80">{online ? t("Accepting orders") : t("Not taking orders")}</span>
        </span>
        {canChange && (
          <span className={cn("relative ms-1 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition", online ? "bg-emerald-600" : "bg-black/25")}>
            <span className={cn("absolute h-[22px] w-[22px] rounded-full bg-white shadow transition-all", online ? "end-0.5" : "start-0.5")} />
          </span>
        )}
      </button>

      {confirming && (
        <div className="absolute start-0 top-full z-50 mt-2 w-72 rounded-2xl border border-black/10 bg-white p-4 text-sm shadow-xl">
          <p className="font-bold">{t("Go offline?")}</p>
          <p className="mt-1 text-ink-soft">{t("Customers won't be able to order until you go online again. Orders you already have are not affected.")}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setConfirming(false)} className="h-10 rounded-xl border border-black/15 font-bold">
              {t("Stay online")}
            </button>
            <button type="button" onClick={() => change(false)} className="h-10 rounded-xl bg-red-600 font-bold text-white">
              {t("Go offline")}
            </button>
          </div>
        </div>
      )}
      {error && <p className="absolute start-0 top-full z-50 mt-2 w-64 rounded-xl bg-red-600 px-3 py-2 text-xs font-semibold text-white shadow-lg">{error}</p>}
    </div>
  );
}
