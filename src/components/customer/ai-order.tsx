"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Mic, SendHorizontal, ShoppingBag, Sparkles, Square, X } from "lucide-react";
import { Sheet } from "@/components/ui/sheet";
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


type Reply = VoiceOrder | { answer: string; restaurant: { slug: string; name: string } | null } | { needLocation: true };
type NewMsg = { role: "user"; text: string } | { role: "assistant"; text: string; restaurant?: { slug: string; name: string } | null; order?: VoiceOrder; error?: boolean };
type Msg = NewMsg & { id: number };

const SUGGESTIONS = ["A burger near me", "Any offers today?", "What do you recommend?", "Something vegetarian under $8", "Where's my order?"];

/**
 * "Ask numnum": a voice (or typed) assistant in a bottom sheet over the page, so the Restaurants tab
 * and the cart keep their layout. Customers ask anything (ingredients, prices, hours, delivery,
 * deals, their order) or order ("a zaatar man2ousheh from Manousheh Corner with khodra"): answers
 * come back as chat bubbles, orders fill the cart and show as a card to check. The conversation is
 * remembered, so "how much is it?" or "add it" follow on. Nothing is ever ordered from here: the
 * customer places the order from the cart.
 */
export function AiOrderButton({ transcribe, className, tile = false }: { transcribe: boolean; className?: string; tile?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = (
    <span className="min-w-0">
      <span className="block text-lg font-black leading-tight">{t("Ask numnum")}</span>
      <span className="mt-0.5 block text-sm leading-snug text-white/90">{t("Order, ask, discover")}</span>
    </span>
  );
  return (
    <>
      {tile ? (
        <button type="button" onClick={() => setOpen(true)} className={cn("flex h-full w-full flex-col justify-between gap-3 rounded-2xl bg-gradient-to-r from-brand-500 via-brand-600 to-[#1b2a4e] p-4 text-start text-white shadow-lg shadow-brand-500/25 active:scale-[0.98]", className)} data-testid="ai-order">
          <span className="flex items-start justify-between">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-white/20">
              <Mic className="h-5 w-5" />
            </span>
            <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs font-extrabold tracking-wide">AI</span>
          </span>
          {label}
        </button>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className={cn("flex w-full items-center gap-3 rounded-2xl bg-gradient-to-r from-brand-500 via-brand-600 to-[#1b2a4e] p-4 text-start text-white shadow-lg shadow-brand-500/25 active:scale-[0.99]", className)} data-testid="ai-order">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/20">
            <Mic className="h-6 w-6" />
          </span>
          <span className="flex-1">{label}</span>
          <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs font-extrabold tracking-wide">AI</span>
        </button>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="Ask numnum" full>
        <AskChat transcribe={transcribe} onClose={() => setOpen(false)} />
      </Sheet>
    </>
  );
}

function AskChat({ transcribe, onClose }: { transcribe: boolean; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const cart = useCart();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const nextId = useRef(1);
  const end = useRef<HTMLDivElement>(null);
  const history = useRef<{ role: "user" | "assistant"; text: string }[]>([]);

  const push = (m: NewMsg) => setMsgs((x) => [...x, { ...m, id: nextId.current++ }]);

  // Each order reply is the complete cart for that restaurant (the server saw what was in it), so
  // "make it 2" or "remove the fries" replaces it. Lines that were already there keep their reel
  // (the order still counts for the reel it came from) and photo.
  function fillCart(o: VoiceOrder): boolean {
    const current = cart.cart;
    const same = current?.restaurantId === o.restaurant.id;
    if (current?.lines.length && !same && !window.confirm(t("Your cart has items from {name}. Replace them with this order from {other}?", { name: current.restaurantName, other: o.restaurant.name }))) return false;
    const before = same ? [...current.lines] : [];
    cart.replaceWith(
      o.restaurant,
      o.lines.map((l) => {
        const i = before.findIndex((b) => b.menuItemId === l.menuItemId);
        if (i < 0) return l;
        const [was] = before.splice(i, 1);
        return { ...l, reelId: was.reelId ?? l.reelId, imageUrl: l.imageUrl ?? was.imageUrl };
      }),
    );
    try {
      sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ restaurant: o.restaurant.name, missing: o.missing, picked: o.picked, reason: o.reason, unmet: o.unmet } satisfies Notice));
      sessionStorage.setItem(VOICE_CHECKOUT_KEY, JSON.stringify({ restaurantId: o.restaurant.id, ...o.checkout } satisfies VoiceCheckout));
    } catch {}
    window.dispatchEvent(new Event(NOTICE_KEY));
    return true;
  }

  // Throws an Error with a message to show; the voice hook and the text box both report it.
  async function ask(said: string) {
    push({ role: "user", text: said });
    setBusy(true);
    try {
      const c = cart.cart;
      const inCart = c?.lines.length ? { restaurantId: c.restaurantId, restaurantName: c.restaurantName, lines: c.lines.map((l) => ({ name: l.name, quantity: l.quantity, summary: l.summary, note: l.note, unitCents: l.unitBaseCents + l.unitOptionsCents })) } : null;
      const send = (extra: object) => postJson<Reply>("/api/voice-order", JSON.stringify({ text: said, history: history.current.slice(-8), cart: inCart, ...extra }), "application/json");
      let r = await send({});
      if ("needLocation" in r) {
        // "Near me": take the phone's position now, remember it as the delivery location, ask again.
        const gps = await currentPosition();
        writeLocation({ ...gps, label: (await placeName(gps)) ?? t("Your location") });
        r = await send(gps);
        if ("needLocation" in r) throw new Error("I couldn't use your location. Try saying the area instead.");
      }
      let reply: string;
      if ("answer" in r) {
        reply = r.answer;
        push({ role: "assistant", text: r.answer, restaurant: r.restaurant });
      } else {
        const added = fillCart(r);
        const items = r.lines.map((l) => `${l.quantity} ${l.name}`).join(", ");
        reply = added ? `Added to the cart from ${r.restaurant.name}: ${items}.` : `Suggested from ${r.restaurant.name}: ${items} (not added).`;
        push({ role: "assistant", text: added ? r.reason : t("Your cart wasn't changed."), order: added ? r : undefined });
      }
      history.current.push({ role: "user", text: said }, { role: "assistant", text: reply });
    } catch (e) {
      push({ role: "assistant", text: t((e as Error).message), error: true });
    } finally {
      setBusy(false);
    }
  }

  const inputRef = useRef<HTMLInputElement>(null);
  const [keyboardMic, setKeyboardMic] = useState(false);
  const voice = useVoiceInput({
    transcribe,
    overlay: false,
    hint: "",
    thinking: "",
    onText: ask,
    // No microphone here (the Android app): open the keyboard and point to its own mic key.
    onNoMic: () => {
      setKeyboardMic(true);
      inputRef.current?.focus();
    },
  });
  const listening = voice.phase === "listening";
  const working = busy || voice.phase === "thinking";

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs, working, listening]);
  useEffect(() => () => voice.cancel(), []); // eslint-disable-line react-hooks/exhaustive-deps

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || working) return;
    setDraft("");
    void ask(text);
  }

  return (
    <div className="flex h-full flex-col" data-testid="ask-chat">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {msgs.length === 0 && (
          <div className="px-1 pb-2 pt-2 text-center">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-gradient-to-br from-brand-500 to-[#1b2a4e] text-white">
              <Sparkles className="h-7 w-7" />
            </span>
            <p className="mt-3 text-lg font-black">{t("Order, ask, discover")}</p>
            <p className="mx-auto mt-1 max-w-xs text-sm text-ink-soft">{t("Ask about dishes, prices, hours or delivery, or just say what you want. In Arabic or English.")}</p>
          </div>
        )}
        {msgs.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex justify-end">
              <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-ee-md bg-ink px-4 py-2.5 text-[15px] text-white" dir="auto" data-testid="ask-user">
                {m.text}
              </p>
            </div>
          ) : (
            <div key={m.id} className="flex justify-start">
              <div className={cn("max-w-[88%] rounded-2xl rounded-es-md px-4 py-2.5 text-[15px]", m.error ? "bg-red-50 text-red-800" : "bg-black/5 text-ink")} data-testid="ask-reply">
                {m.text && <p className="whitespace-pre-wrap" dir="auto">{m.text}</p>}
                {m.order && <OrderCard o={m.order} />}
                {m.order && (
                  <button type="button" onClick={() => (onClose(), router.push("/cart"))} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-extrabold text-white" data-testid="ask-view-cart">
                    <ShoppingBag className="h-4 w-4" /> {t("View cart and order")}
                  </button>
                )}
                {m.restaurant && !m.order && (
                  <Link href={`/r/${m.restaurant.slug}`} onClick={onClose} className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-brand-600">
                    {t("Open {name}", { name: m.restaurant.name })} <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                  </Link>
                )}
              </div>
            </div>
          ),
        )}
        {(working || listening) && (
          <div className={cn("flex", listening ? "justify-end" : "justify-start")}>
            <p className="rounded-2xl bg-black/5 px-4 py-2.5 text-[15px] text-ink-soft" dir="auto">
              {listening ? (voice.heard ? `“${voice.heard}”` : t("Listening…")) : <span className="inline-flex gap-1"><Dot /><Dot d="150ms" /><Dot d="300ms" /></span>}
            </p>
          </div>
        )}
        <div ref={end} />
      </div>

      <div className="border-t border-black/5 bg-white px-3 pb-3 pt-2">
        {msgs.length === 0 && (
          <div className="-mx-3 mb-2 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" disabled={working} onClick={() => void ask(t(s))} className="shrink-0 rounded-full border border-black/10 bg-white px-3.5 py-2 text-sm font-semibold">
                {t(s)}
              </button>
            ))}
          </div>
        )}
        {keyboardMic && (
          <p className="mb-2 flex items-center gap-1.5 rounded-xl bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-700" data-testid="keyboard-mic-hint">
            <Mic className="h-4 w-4 shrink-0" /> {t("Tap the mic on your keyboard and speak, then tap send.")}
          </p>
        )}
        <form onSubmit={submit} className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={listening ? t("Listening… tap the mic when done") : t("Type or tap the mic")}
            className="input h-12 min-w-0 flex-1 rounded-full px-4"
            dir="auto"
            enterKeyHint="send"
            disabled={listening}
            data-testid="ask-input"
          />
          {draft.trim() ? (
            <button type="submit" disabled={working} className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-brand-500 text-white disabled:opacity-50" aria-label={t("Send")}>
              <SendHorizontal className="h-5 w-5 rtl:rotate-180" />
            </button>
          ) : (
            <button
              type="button"
              disabled={working && !listening}
              onClick={() => (listening ? voice.stop() : voice.start())}
              className={cn("relative grid h-12 w-12 shrink-0 place-items-center rounded-full text-white disabled:opacity-50", listening ? "bg-red-500" : "bg-gradient-to-br from-brand-500 to-[#1b2a4e]")}
              aria-label={listening ? t("Done speaking") : t("Speak")}
              data-testid="ask-mic"
            >
              {listening && <span className="absolute inset-0 animate-ping rounded-full bg-red-500/40" />}
              {listening ? <Square className="relative h-4 w-4 fill-current" /> : <Mic className="h-5 w-5" />}
            </button>
          )}
        </form>
      </div>
      {voice.ui}
    </div>
  );
}

function Dot({ d = "0ms" }: { d?: string }) {
  return <span className="h-2 w-2 animate-bounce rounded-full bg-ink-muted" style={{ animationDelay: d }} />;
}

/** What was put in the cart, with anything to check. */
function OrderCard({ o }: { o: VoiceOrder }) {
  const t = useT();
  return (
    <div className="mt-2 rounded-xl bg-white p-3 text-sm shadow-sm" data-testid="ask-order">
      <div className="flex items-center gap-1.5 font-extrabold">
        <ShoppingBag className="h-4 w-4 text-brand-500" /> {t("Added to your cart from {name}", { name: o.restaurant.name })}
      </div>
      <ul className="mt-2 space-y-1">
        {o.lines.map((l, i) => (
          <li key={i} className="flex gap-2">
            <span className="font-bold">{l.quantity}×</span>
            <span className="min-w-0">
              {l.name}
              {(l.summary.length > 0 || l.note) && <span className="block text-xs text-ink-muted">{[...l.summary, l.note].filter(Boolean).join(" · ")}</span>}
            </span>
          </li>
        ))}
      </ul>
      {o.picked.length > 0 && <p className="mt-2 text-xs text-ink-soft">{t("Chosen for you: {choice}. You can change it in the cart.", { choice: o.picked.join(", ") })}</p>}
      {o.unmet.map((u) => (
        <p key={u} className="mt-1.5 text-xs font-semibold text-amber-800" dir="auto">⚠ {u}</p>
      ))}
      {o.missing.length > 0 && <p className="mt-1.5 text-xs font-semibold text-red-700">{t("Not on the menu: {items}", { items: o.missing.join(", ") })}</p>}
    </div>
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
