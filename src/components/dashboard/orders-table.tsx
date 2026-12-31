"use client";

import { showDealSummary } from "@/lib/deals";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Banknote, Bike, CalendarClock, CalendarDays, Check, ChevronDown, Clock, MapPin, Phone, ShoppingBag, StickyNote, UserRound, X } from "lucide-react";
import { WhatsAppIcon } from "@/components/brand-icons";
import { driverWhatsAppUrl } from "@/lib/driver-message";
import { orderAction } from "@/actions/orders";
import { formatMoney, formatRate } from "@/lib/money";
import { formatPhone } from "@/lib/phone";
import { IN_PROGRESS_STATUSES, STATUS_META, isActive, type OrderStatusKey } from "@/lib/order-status";
import { slotLabel } from "@/lib/preorder";
import { cn, formatDateTime } from "@/lib/utils";
import { useNow } from "@/lib/use-now";
import { Badge, EmptyState } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { rich, useLocale, useT } from "@/i18n/client";
import type { T } from "@/i18n/core";

type Order = {
  id: string;
  reference: string;
  createdAt: string;
  status: OrderStatusKey;
  fulfillment: "DELIVERY" | "PICKUP";
  customerName: string;
  customerPhone: string;
  address: string;
  notes: string | null;
  mapsUrl: string | null;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  deliveryFeeCents: number;
  deliveryFeeWaivedCents: number;
  dealSummary: string | null;
  totalCents: number;
  changeForCents: number | null;
  estimatedMinutes: number | null;
  /** A pre-order: start of the delivery slot (ISO). */
  scheduledFor?: string | null;
  acceptedAt: string | null;
  reason: string | null;
  canceledBy: string | null;
  autoCompleted: boolean;
  items: { name: string; quantity: number; lineTotalCents: number; options: string[]; note: string | null }[];
  commission: { commissionCents: number; status: string; rateBps: number } | null;
};

const REJECT_REASONS = ["Item(s) unavailable", "Outside delivery area", "Too busy right now", "Closing soon", "Customer unreachable"];
const FAIL_REASONS = ["Customer canceled by phone", "Customer unreachable", "Customer refused the order", "Wrong address", "Customer didn't pick up"];
const ETAS = [15, 20, 30, 45, 60, 90];
const IN_PROGRESS: OrderStatusKey[] = IN_PROGRESS_STATUSES;
// Options that take something out ("No pickles", "Without onions", "بدون بصل"): highlighted for the kitchen.
const REMOVAL = /^(no|without|bala|بدون|بلا)\b|^(بدون|بلا)/i;

function minutesAgo(iso: string, now: number | null, t: T, lang: string) {
  if (now == null) return formatDateTime(iso, lang);
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  return m < 1 ? t("just now") : m < 60 ? t("{n} min ago", { n: m }) : formatDateTime(iso, lang);
}

export function OrdersTable({ orders, defaultEta, restaurantName }: { orders: Order[]; defaultEta: number; restaurantName: string }) {
  const t = useT();
  const lang = useLocale();
  const now = useNow();
  // Active orders start open (staff need the address, phone and next step); closed ones start collapsed.
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setToggled((t) => {
    const n = new Set(t);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const [reasonFor, setReasonFor] = useState<{ order: Order; kind: "REJECT" | "FAIL" } | null>(null);
  const [reason, setReason] = useState("");
  const [etaFor, setEtaFor] = useState<Record<string, number>>({});
  const [pending, start] = useTransition();
  const router = useRouter();
  const toast = useToast();

  const act = (id: string, a: "ACCEPT" | "REJECT" | "PREPARING" | "DISPATCH" | "COMPLETE" | "FAIL", opts: { reason?: string; etaMinutes?: number } = {}) => {
    // Accept / Reject stops the new-order ringing at once, before the server answers (on a slow
    // connection that takes seconds). Sent outside the transition so it isn't held back with it.
    if (a === "ACCEPT" || a === "REJECT") window.dispatchEvent(new CustomEvent("nn:order-handled", { detail: { id } }));
    start(async () => {
      const r = await orderAction(id, a, opts);
      if (r.ok) toast(r.message ?? "Done", "success");
      else toast(r.error, "error");
      router.refresh();
    });
  };

  if (!orders.length) return <div className="card"><EmptyState title="No orders here" body="New orders appear here instantly, with a sound alert if you turn it on." /></div>;

  return (
    <div className={cn("space-y-2.5", pending && "opacity-70")}>
      {orders.map((o) => {
        const s = STATUS_META[o.status];
        const expanded = isActive(o.status) !== toggled.has(o.id);
        const delivery = o.fulfillment === "DELIVERY";
        const due = o.acceptedAt && o.estimatedMinutes ? new Date(new Date(o.acceptedAt).getTime() + o.estimatedMinutes * 60000) : null;
        return (
          <div key={o.id} className={cn("overflow-hidden rounded-2xl border border-black/15 bg-white shadow-sm", o.status === "PLACED" && "border-brand-500 ring-2 ring-brand-500")} data-testid="order-card">
            {/* Header: what, when and how much. Tapping it folds the order. */}
            <button onClick={() => toggle(o.id)} className="flex w-full items-start gap-3 p-4 text-start" aria-expanded={expanded}>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-extrabold">{o.reference}</span>
                  <Badge tone={s.tone}>{t(s.label)}</Badge>
                  {o.autoCompleted && <Badge tone="amber">{t("auto-completed")}</Badge>}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-black/5 px-3 py-1 font-semibold">
                    {delivery ? <Bike className="h-4 w-4" /> : <ShoppingBag className="h-4 w-4" />} {delivery ? t("Delivery") : t("Pickup")}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-ink-soft">
                    <CalendarDays className="h-4 w-4" /> {minutesAgo(o.createdAt, now, t, lang)}
                  </span>
                </div>
                {o.scheduledFor && (
                  <div className="flex items-center gap-2 rounded-xl bg-amber-100 px-3 py-2 text-amber-950" data-testid="order-preorder">
                    <CalendarClock className="h-5 w-5 shrink-0" />
                    <span>
                      <span className="block text-[11px] font-extrabold uppercase tracking-wide">{t("Pre-order")} · {delivery ? t("Deliver") : t("Pickup")}</span>
                      <span className="text-base font-extrabold">{slotLabel(o.scheduledFor, lang)}</span>
                    </span>
                  </div>
                )}
                {due && !o.scheduledFor && IN_PROGRESS.includes(o.status) && (
                  <div className="inline-flex items-center gap-1.5 text-sm font-bold">
                    <Clock className="h-4 w-4" /> {t("Due {time}", { time: due.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" }) })}
                  </div>
                )}
              </div>
              <div className="shrink-0 border-s border-black/10 ps-3 text-end">
                <div className="tabular text-2xl font-black leading-tight">{formatMoney(o.totalCents, o.currency)}</div>
                <div className="text-xs text-ink-muted">{t("Cash to collect")}</div>
                <ChevronDown className={cn("ms-auto mt-1 h-5 w-5 text-ink-muted transition", expanded && "rotate-180")} />
              </div>
            </button>

            {/* Where the order is: Accepted → Preparing → Out for delivery / Ready → Delivered / Picked up. */}
            {(IN_PROGRESS.includes(o.status) || o.status === "COMPLETED") && <Progress status={o.status} delivery={delivery} t={t} />}

            {o.status === "PLACED" && (
              // New order: the decision comes first, with big green/red buttons.
              <div className="border-t border-black/10 bg-white p-4">
                {o.scheduledFor ? (
                  <p className="mb-3 text-sm font-semibold text-ink-soft">{t("Accept only if you can have it ready for this time. The customer can't cancel after you accept.")}</p>
                ) : (
                <>
                <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-muted">
                  <Clock className="h-3.5 w-3.5" /> {delivery ? t("Delivery time") : t("Ready in")}
                </div>
                <div className="no-scrollbar -mx-4 mb-3 flex gap-2 overflow-x-auto px-4">
                  {Array.from(new Set([defaultEta, ...ETAS]))
                    .sort((a, b) => a - b)
                    .map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setEtaFor((e) => ({ ...e, [o.id]: m }))}
                        className={cn("h-10 shrink-0 rounded-full border-2 px-4 text-sm font-bold transition", (etaFor[o.id] ?? defaultEta) === m ? "border-emerald-600 bg-emerald-50 text-emerald-800" : "border-black/10 bg-white text-ink-soft")}
                      >
                        {t("{n} min", { n: m })}
                      </button>
                    ))}
                </div>
                </>
                )}
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      setReasonFor({ order: o, kind: "REJECT" });
                      setReason("");
                    }}
                    className="flex h-14 items-center justify-center gap-1.5 rounded-2xl bg-red-600 text-base font-extrabold text-white shadow-lg shadow-red-600/25 transition active:scale-[0.97] disabled:opacity-60"
                  >
                    <X className="h-5 w-5" strokeWidth={3} /> {t("Reject")}
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => act(o.id, "ACCEPT", o.scheduledFor ? {} : { etaMinutes: etaFor[o.id] ?? defaultEta })}
                    className="col-span-2 flex h-14 items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-lg font-extrabold text-white shadow-lg shadow-emerald-600/30 transition active:scale-[0.97] disabled:opacity-60"
                  >
                    <Check className="h-6 w-6" strokeWidth={3} /> {o.scheduledFor ? t("Accept pre-order") : t("Accept · {n} min", { n: etaFor[o.id] ?? defaultEta })}
                  </button>
                </div>
              </div>
            )}

            {expanded && (
              <div className="space-y-3 border-t border-black/10 bg-cream/40 p-3 sm:p-4">
                <div className="grid gap-3 md:grid-cols-2">
                  {/* Order items */}
                  <section className="rounded-xl border border-black/10 bg-white p-3.5">
                    <div className="mb-2 flex items-center justify-between border-b border-black/10 pb-2">
                      <h3 className="text-base font-extrabold">{t("Order items")}</h3>
                      <span className="text-sm text-ink-muted">{t("{n} items", { n: o.items.reduce((n, i) => n + i.quantity, 0) })}</span>
                    </div>
                    <ul className="divide-y divide-black/5">
                      {o.items.map((i, idx) => (
                        <li key={idx} className="flex items-start gap-3 py-2.5">
                          <span className="tabular grid h-10 min-w-11 shrink-0 place-items-center rounded-lg border border-black/15 px-2 text-base font-extrabold">{i.quantity}×</span>
                          <div className="min-w-0 flex-1">
                            <div className="font-bold">{i.name}</div>
                            {i.options.length > 0 && (
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-1 text-xs text-ink-muted">
                                {i.options.map((opt, k) => (
                                  <span key={k} className="inline-flex items-center gap-1">
                                    {k > 0 && <span aria-hidden>·</span>}
                                    {/* "No pickles", "Without onions": easy to miss in the kitchen, so highlighted. */}
                                    <span className={cn(REMOVAL.test(opt) && "rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900")}>{opt}</span>
                                  </span>
                                ))}
                              </div>
                            )}
                            {i.note && <div className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900">“{i.note}”</div>}
                          </div>
                          <span className="tabular shrink-0 font-semibold">{formatMoney(i.lineTotalCents, o.currency)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>

                  {/* Customer & delivery */}
                  <section className="rounded-xl border border-black/10 bg-white p-3.5 text-sm">
                    <h3 className="mb-2 border-b border-black/10 pb-2 text-base font-extrabold">{delivery ? t("Customer & delivery") : t("Customer & pickup")}</h3>
                    <div className="space-y-2">
                      <div className="flex items-center gap-2.5">
                        <UserRound className="h-[18px] w-[18px] shrink-0 text-ink-muted" />
                        <span className="font-bold">{o.customerName}</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <Phone className="h-[18px] w-[18px] shrink-0 text-ink-muted" />
                        <span className="tabular" dir="ltr">{formatPhone(o.customerPhone)}</span>
                      </div>
                      {delivery && o.address && (
                        <div className="flex items-start gap-2.5">
                          <MapPin className="mt-0.5 h-[18px] w-[18px] shrink-0 text-ink-muted" />
                          <span>{o.address}</span>
                        </div>
                      )}
                      {o.notes && (
                        <div className="flex items-start gap-2.5">
                          <StickyNote className="mt-0.5 h-[18px] w-[18px] shrink-0 text-ink-muted" />
                          <span className="text-ink-soft">{o.notes}</span>
                        </div>
                      )}
                    </div>
                    {/* One tap to reach the customer: WhatsApp (chat opens with a ready message), a phone call, or the map. */}
                    <div className={cn("mt-3 grid gap-2", o.mapsUrl ? "grid-cols-3" : "grid-cols-2")}>
                      <a
                        href={`https://wa.me/${o.customerPhone}?text=${encodeURIComponent(t("Hi {name}, this is {restaurant} about your order {ref}.", { name: o.customerName.split(" ")[0], restaurant: restaurantName, ref: o.reference }))}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-black/15 bg-white text-sm font-bold text-[#128C4A] active:scale-[0.98]"
                        aria-label={t("WhatsApp {name}", { name: o.customerName })}
                      >
                        <WhatsAppIcon className="h-5 w-5" /> {t("WhatsApp")}
                      </a>
                      <a href={`tel:+${o.customerPhone}`} className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-black/15 bg-white text-sm font-bold active:scale-[0.98]" aria-label={t("Call {name}", { name: o.customerName })}>
                        <Phone className="h-4 w-4" /> {t("Call")}
                      </a>
                      {o.mapsUrl && (
                        <a href={o.mapsUrl} target="_blank" rel="noopener noreferrer" className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-black/15 bg-white text-sm font-bold active:scale-[0.98]">
                          <MapPin className="h-4 w-4" /> {t("Map")}
                        </a>
                      )}
                    </div>
                  </section>
                </div>

                {/* Payment summary */}
                <section className="rounded-xl border border-black/10 bg-white p-3.5 text-sm">
                  <h3 className="mb-2 border-b border-black/10 pb-2 text-base font-extrabold">{t("Payment summary")}</h3>
                  <div className="space-y-1">
                    <div className="flex justify-between text-ink-soft">
                      <span>{t("Subtotal")}</span>
                      <span className="tabular">{formatMoney(o.subtotalCents, o.currency)}</span>
                    </div>
                    {o.discountCents > 0 && (
                      <div className="flex justify-between text-emerald-700" data-testid="order-deal">
                        <span>{showDealSummary(t, o.dealSummary) ?? t("Deal discount")}</span>
                        <span className="tabular">−{formatMoney(o.discountCents, o.currency)}</span>
                      </div>
                    )}
                    {delivery && (
                      <div className="flex justify-between text-ink-soft">
                        <span>{t("Delivery fee")}</span>
                        <span className="tabular">{o.deliveryFeeWaivedCents > 0 ? <><s className="me-1.5">{formatMoney(o.deliveryFeeWaivedCents, o.currency)}</s><span className="text-emerald-700">{t("Free (your deal)")}</span></> : formatMoney(o.deliveryFeeCents, o.currency)}</span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-black/10 pt-1.5 text-base font-extrabold">
                      <span>{t("Total")}</span>
                      <span className="tabular">{formatMoney(o.totalCents, o.currency)}</span>
                    </div>
                    <div className="flex justify-between text-ink-soft">
                      <span>{t("Commission")}</span>
                      <span>{o.commission ? `${formatMoney(o.commission.commissionCents)} (${formatRate(o.commission.rateBps)}) · ${t(o.commission.status.toLowerCase())}` : t("None yet")}</span>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center gap-2.5 rounded-xl bg-emerald-50 px-3 py-2.5 text-emerald-900">
                    <Banknote className="h-5 w-5 shrink-0" />
                    <span className="text-base">
                      {rich(t, "Collect {amount} in cash", { amount: <b className="tabular">{formatMoney(o.totalCents, o.currency)}</b> })}
                      {o.changeForCents
                        ? <span className="block text-sm">{rich(t, "pays with {bill}, bring {change} change", { bill: <span className="tabular">{formatMoney(o.changeForCents, o.currency)}</span>, change: <b className="tabular">{formatMoney(o.changeForCents - o.totalCents, o.currency)}</b> })}</span>
                        : null}
                    </span>
                  </div>
                  {o.reason && <div className="mt-2 text-xs text-red-600">{o.status === "CANCELED" ? (o.canceledBy === "ADMIN" ? t("Canceled by numnum") : t("Canceled by the customer")) : t("Reason")}: {t(o.reason)}</div>}
                </section>

                {/* What to do next: one big button for the next step, the others smaller. */}
                {IN_PROGRESS.includes(o.status) && (
                  <div className="space-y-2.5">
                    {delivery && ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"].includes(o.status) && (
                      <a href={driverWhatsAppUrl(o, restaurantName)} target="_blank" rel="noopener noreferrer" className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-[#25D366] bg-white text-base font-bold text-[#128C4A] active:scale-[0.99]">
                        <WhatsAppIcon className="h-5 w-5" /> {t("Send to driver on WhatsApp")}
                      </a>
                    )}
                    <NextSteps order={o} delivery={delivery} t={t} pending={pending} act={act} onFail={() => { setReasonFor({ order: o, kind: "FAIL" }); setReason(""); }} />
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      <Sheet open={!!reasonFor} onClose={() => setReasonFor(null)} title={reasonFor?.kind === "REJECT" ? t("Reject {ref}", { ref: reasonFor.order.reference }) : t("Report problem · {ref}", { ref: reasonFor?.order.reference ?? "" })}>
        <div className="space-y-3 p-5">
          <div className="flex flex-wrap gap-2">
            {(reasonFor?.kind === "REJECT" ? REJECT_REASONS : FAIL_REASONS).map((r) => (
              <button key={r} onClick={() => setReason(t(r))} className={cn("chip text-xs", reason === t(r) && "chip-active")}>
                {t(r)}
              </button>
            ))}
          </div>
          <textarea className="input" placeholder={reasonFor?.kind === "REJECT" ? t("Reason (shown to the customer)") : t("What happened?")} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          <p className="text-xs text-ink-muted">{reasonFor?.kind === "REJECT" ? t("The customer is notified right away. Frequent rejections are reviewed by numnum.") : t("Use this when the customer canceled or didn't receive the order. numnum reviews these orders.")}</p>
          <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-100" data-testid="verdict-warning">
            {reasonFor?.kind === "REJECT"
              ? t("The customer will be asked if they still received food from this order. If they say yes, commission applies.")
              : t("The customer will be asked to confirm. If they say they received the food or didn't cancel, commission applies.")}
          </div>
          <Button
            variant="danger"
            block
            disabled={!reason.trim()}
            onClick={() => {
              act(reasonFor!.order.id, reasonFor!.kind, { reason });
              setReasonFor(null);
            }}
          >
            {reasonFor?.kind === "REJECT" ? t("Reject order") : t("Mark as not delivered")}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

type Act = (id: string, a: "ACCEPT" | "REJECT" | "PREPARING" | "DISPATCH" | "COMPLETE" | "FAIL", opts?: { reason?: string; etaMinutes?: number }) => void;

/** Accepted → Preparing → Out for delivery (Ready for pickup) → Delivered (Picked up). */
function Progress({ status, delivery, t }: { status: OrderStatusKey; delivery: boolean; t: T }) {
  const steps = [t("Accepted"), t("Preparing"), delivery ? t("Out for delivery") : t("Ready for pickup"), delivery ? t("Delivered") : t("Picked up")];
  const at = status === "ACCEPTED" ? 0 : status === "PREPARING" ? 1 : status === "COMPLETED" ? 3 : 2;
  return (
    <ol className="flex border-t border-black/10 px-2 py-3" aria-label={t("Order progress")}>
      {steps.map((label, i) => (
        <li key={i} className="relative flex flex-1 flex-col items-center gap-1 text-center" aria-current={i === at ? "step" : undefined}>
          {i > 0 && <span className={cn("absolute end-1/2 top-3.5 h-0.5 w-full -translate-y-1/2", i <= at ? "bg-blue-600" : "bg-black/10")} aria-hidden />}
          <span className={cn("relative z-10 grid h-7 w-7 place-items-center rounded-full border-2", i <= at ? "border-blue-600 bg-blue-600 text-white" : "border-black/20 bg-white")}>
            {i <= at && <Check className="h-4 w-4" strokeWidth={3} />}
          </span>
          <span className={cn("text-xs leading-tight", i === at ? "font-bold text-blue-700" : i < at ? "text-ink-soft" : "text-ink-muted")}>{label}</span>
        </li>
      ))}
    </ol>
  );
}

/** The next step as one big button; later steps (allowed to skip to) and "not delivered" below it. */
function NextSteps({ order: o, delivery, t, pending, act, onFail }: { order: Order; delivery: boolean; t: T; pending: boolean; act: Act; onFail: () => void }) {
  const dispatch = { a: "DISPATCH" as const, label: delivery ? t("Out for delivery") : t("Ready for pickup") };
  const complete = { a: "COMPLETE" as const, label: delivery ? t("Delivered · cash collected") : t("Picked up · cash collected") };
  const steps =
    o.status === "ACCEPTED" ? [{ a: "PREPARING" as const, label: t("Start preparing") }, dispatch, complete] : o.status === "PREPARING" ? [dispatch, complete] : [complete];
  const [next, ...later] = steps;
  return (
    <>
      {later.length > 0 && (
        <div className={cn("grid gap-2", later.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
          {later.map((s) => (
            <button key={s.a} type="button" disabled={pending} onClick={() => act(o.id, s.a)} className="h-11 rounded-xl border border-black/10 bg-black/[0.04] px-2 text-sm font-semibold text-ink-soft active:scale-[0.98] disabled:opacity-60">
              {s.label}
            </button>
          ))}
        </div>
      )}
      <button type="button" onClick={onFail} className="block w-full py-1 text-center text-sm font-bold text-red-600">
        {delivery ? t("Canceled / not delivered") : t("Canceled / not picked up")}
      </button>
      <button type="button" disabled={pending} onClick={() => act(o.id, next.a)} className="relative flex h-14 w-full items-center justify-center rounded-2xl bg-brand-500 px-12 text-lg font-extrabold text-white shadow-lg shadow-brand-500/25 transition active:scale-[0.98] disabled:opacity-60" data-testid="order-next-step">
        {/* The arrow sits on the edge so the label stays exactly centred. */}
        <span className="text-center">{next.label}</span>
        <ArrowRight className="absolute end-5 top-1/2 h-6 w-6 -translate-y-1/2 rtl:rotate-180" />
      </button>
    </>
  );
}
