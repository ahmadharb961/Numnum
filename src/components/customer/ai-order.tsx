"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Mic, Sparkles, X } from "lucide-react";
import { useCart, type CartLine } from "./cart";
import { postJson, useVoiceInput } from "./voice-input";
import { useT } from "@/i18n/client";
import { placeName, writeLocation } from "./location-picker";
import { cn } from "@/lib/utils";

type VoiceOrder = {
  restaurant: { id: string; slug: string; name: string; currency: string };
  lines: Omit<CartLine, "key">[];
  missing: string[];
  picked: string[];
  reason: string;
  unmet: string[];
  checkout: { fulfillment: "DELIVERY" | "PICKUP" | null; addressId: string | null; point: { lat: number; lng: number } | null };
};
type Notice = { restaurant: string; missing: string[]; picked: string[]; reason?: string; unmet?: string[] };

const NOTICE_KEY = "nn_voice_order_notice";
/** Read by checkout: delivery or pickup and the saved address the customer asked for. */
export const VOICE_CHECKOUT_KEY = "nn_voice_checkout";
export type VoiceCheckout = { restaurantId: string; fulfillment: "DELIVERY" | "PICKUP" | null; addressId: string | null; point?: { lat: number; lng: number } | null };

/** The phone's position right now, for "near me" (asks for permission the first time). */
function currentPosition(): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("Allow location so I can find restaurants near you, or say the area instead."));
    if (!navigator.geolocation) return fail();
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: Math.round(p.coords.latitude * 1e5) / 1e5, lng: Math.round(p.coords.longitude * 1e5) / 1e5 }),
      fail,
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 },
    );
  });
}

function withoutKey(l: CartLine): Omit<CartLine, "key"> {
  const copy: Partial<CartLine> = { ...l };
  delete copy.key;
  return copy as Omit<CartLine, "key">;
}

/**
 * "Tap and say your order": the customer says e.g. "a zaatar man2ousheh from Manousheh Corner with
 * khodra and a Diet Pepsi", AI fills the cart, and the cart opens for them to check and place it.
 * Shown on the Restaurants tab and in the empty cart only.
 */
/** `tile`: the half-width card next to NumOffers on the Restaurants tab; otherwise a full-width banner. */
export function AiOrderButton({ transcribe, className, tile = false }: { transcribe: boolean; className?: string; tile?: boolean }) {
  const t = useT();
  const router = useRouter();
  const cart = useCart();
  const voice = useVoiceInput({
    transcribe,
    hint: t("Try: “a zaatar man2ousheh from Manousheh Corner with khodra and a Diet Pepsi”"),
    thinking: t("Preparing your cart…"),
    onText: async (said) => {
      let o = await postJson<VoiceOrder | { needLocation: true }>("/api/voice-order", JSON.stringify({ text: said }), "application/json");
      if ("needLocation" in o) {
        // "Near me": take the phone's position now, remember it as the delivery location, ask again.
        const gps = await currentPosition();
        writeLocation({ ...gps, label: (await placeName(gps)) ?? t("Your location") });
        o = await postJson<VoiceOrder | { needLocation: true }>("/api/voice-order", JSON.stringify({ text: said, ...gps }), "application/json");
        if ("needLocation" in o) throw new Error("I couldn't use your location. Try saying the area instead.");
      }
      const current = cart.cart;
      if (current?.lines.length && current.restaurantId !== o.restaurant.id) {
        if (!window.confirm(t("Your cart has items from {name}. Replace them with this order from {other}?", { name: current.restaurantName, other: o.restaurant.name }))) return;
        cart.replaceWith(o.restaurant, o.lines);
      } else if (current?.lines.length) {
        // Same restaurant: keep what's there and add these (replaceWith merges identical lines).
        cart.replaceWith(o.restaurant, [...current.lines.map(withoutKey), ...o.lines]);
      } else cart.replaceWith(o.restaurant, o.lines);
      try {
        sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ restaurant: o.restaurant.name, missing: o.missing, picked: o.picked, reason: o.reason, unmet: o.unmet } satisfies Notice));
        sessionStorage.setItem(VOICE_CHECKOUT_KEY, JSON.stringify({ restaurantId: o.restaurant.id, ...o.checkout } satisfies VoiceCheckout));
      } catch {}
      window.dispatchEvent(new Event(NOTICE_KEY));
      router.push("/cart");
    },
  });

  if (tile)
    return (
      <>
        <button type="button" onClick={voice.start} className={cn("flex h-full w-full flex-col justify-between gap-3 rounded-2xl bg-gradient-to-r from-brand-500 via-brand-600 to-[#1b2a4e] p-4 text-start text-white shadow-lg shadow-brand-500/25 active:scale-[0.98]", className)} data-testid="ai-order">
          <span className="flex items-start justify-between">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-white/20">
              <Mic className="h-5 w-5" />
            </span>
            <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs font-extrabold tracking-wide">AI</span>
          </span>
          <span className="min-w-0">
            <span className="block text-lg font-black leading-tight">{t("Order with voice")}</span>
            <span className="mt-0.5 block text-sm leading-snug text-white/90">{t("AI fills your cart")}</span>
          </span>
        </button>
        {voice.ui}
      </>
    );

  return (
    <>
      <button
        type="button"
        onClick={voice.start}
        className={cn("flex w-full items-center gap-3 rounded-2xl bg-gradient-to-r from-brand-500 via-brand-600 to-[#1b2a4e] p-4 text-start text-white shadow-lg shadow-brand-500/25 active:scale-[0.99]", className)}
        data-testid="ai-order"
      >
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/20">
          <Sparkles className="h-6 w-6" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-black leading-tight">{t("Tap and say your order")}</span>
          <span className="block text-sm text-white/90">{t("AI fills your cart. You check it and order.")}</span>
        </span>
        <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs font-extrabold tracking-wide">AI</span>
      </button>
      {voice.ui}
    </>
  );
}

/** In the cart, right after a voice order: what to check (choices made for them, things not found). */
export function VoiceOrderNotice() {
  const t = useT();
  const [n, setN] = useState<Notice | null>(null);
  useEffect(() => {
    const read = () => {
      try {
        const raw = sessionStorage.getItem(NOTICE_KEY);
        setN(raw ? (JSON.parse(raw) as Notice) : null);
      } catch {}
    };
    read();
    window.addEventListener(NOTICE_KEY, read);
    return () => window.removeEventListener(NOTICE_KEY, read);
  }, []);
  if (!n) return null;
  const close = () => {
    try {
      sessionStorage.removeItem(NOTICE_KEY);
    } catch {}
    setN(null);
  };
  return (
    <div className="relative mb-3 rounded-2xl border border-brand-200 bg-gradient-to-r from-brand-50 to-[#eef1f8] p-4 pe-11 text-sm" data-testid="voice-order-notice">
      <button type="button" onClick={close} className="absolute end-3 top-3 grid h-7 w-7 place-items-center rounded-full bg-white/80" aria-label={t("Close")}>
        <X className="h-3.5 w-3.5" />
      </button>
      <div className="flex items-center gap-2 font-extrabold text-brand-700">
        <Sparkles className="h-4 w-4" /> {t("Added by voice from {name}", { name: n.restaurant })}
      </div>
      {n.reason && <p className="mt-1 font-semibold text-ink" data-testid="voice-order-reason">{n.reason}</p>}
      <p className="mt-1 text-ink-soft">{t("Check your order before placing it.")}</p>
      {!!n.unmet?.length && (
        <ul className="mt-2 space-y-0.5 font-semibold text-amber-800" data-testid="voice-order-unmet">
          {n.unmet.map((u) => (
            <li key={u}>⚠ {u}</li>
          ))}
        </ul>
      )}
      {n.picked.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-ink-soft">
          {n.picked.map((p) => (
            <li key={p}>• {t("Chosen for you: {choice}. Tap Edit to change it.", { choice: p })}</li>
          ))}
        </ul>
      )}
      {n.missing.length > 0 && <p className="mt-2 font-semibold text-red-700">{t("Not on the menu: {items}", { items: n.missing.join(", ") })}</p>}
    </div>
  );
}
