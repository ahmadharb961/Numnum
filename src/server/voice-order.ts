import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "./db";
import { LIVE_DISH } from "./dish-visibility";
import { getMainImages } from "./menu";
import { SmartSearchError, smartSearchConfigured } from "./smart-search";
import { MAX_SMART_TEXT } from "@/lib/smart-search";
import { buildVoiceLines, ORDER_LINES_SCHEMA, orderLinesPrompt, PICK_RESTAURANT_SCHEMA, pickRestaurantPrompt, type VoiceMenuItem, type VoiceRestaurant } from "@/lib/voice-order";
import { hoursToday, isOpenAt, type OpeningHours } from "@/lib/hours";
import { formatMoney as fmtMoney } from "@/lib/money";
import { normalizeZones, quoteDelivery } from "@/lib/geo";
import { dealText } from "@/lib/deals";
import { getCurrentUser } from "./auth";
import { customerLocation } from "./location";
import { getSettings } from "./settings";
import { liveDeals } from "./deals";
import { publicReelWhere } from "./feed";

export type Turn = { role: "user" | "assistant"; text: string };

/** Earlier turns of the conversation as API messages: alternating, starting with the customer. */
function priorMessages(history: Turn[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const h of history) {
    const role = h.role === "assistant" ? "assistant" : "user";
    if (!out.length && role !== "user") continue;
    if (out.length && out[out.length - 1].role === role) continue;
    out.push({ role, content: h.text.slice(0, 600) });
  }
  if (out.length && out[out.length - 1].role === "user") out.pop();
  return out;
}

/** Which Claude model runs Ask numnum: ASK_AI_MODEL in the hosting settings, "sonnet" for higher quality, otherwise Haiku (fastest, cheapest). */
export function askModel(setting = process.env.ASK_AI_MODEL): "claude-sonnet-5-5" | "claude-haiku-5-5" {
  return setting?.trim().toLowerCase() === "sonnet" ? "claude-sonnet-5-5" : "claude-haiku-5-5";
}

async function ask(system: string, text: string, schema: Record<string, unknown>, history: Turn[] = [], effort: "low" | "medium" = "low"): Promise<unknown> {
  try {
    const msg = await new Anthropic().messages.create({
      model: askModel(),
      max_tokens: 8000,
      output_config: { effort, format: { type: "json_schema", schema } },
      system,
      messages: [...priorMessages(history), { role: "user", content: text }],
    });
    const block = msg.content.find((b) => b.type === "text");
    if (msg.stop_reason === "refusal" || !block || block.type !== "text") throw new SmartSearchError("Try saying it another way");
    return JSON.parse(block.text);
  } catch (e) {
    if (e instanceof SmartSearchError) throw e;
    if (e instanceof Anthropic.RateLimitError) throw new SmartSearchError("Voice ordering is busy. Try again in a moment.");
    console.error("[voice-order]", e);
    throw new SmartSearchError("Voice ordering isn't available right now. Try again in a minute.");
  }
}

/** Rough door-to-door estimate: preparation, a few minutes to hand over, then ~3 min per km in the city. */
const deliveryMinutes = (prep: number, km: number) => Math.round(prep + 5 + km * 3);

/**
 * "a classic burger from the top rated place, under 30 minutes, to my home" → the restaurant, how
 * to get it, and cart lines (never an order: the customer checks the cart and places it).
 * Step 1: the model sees every restaurant open now with the facts a request may depend on (rating,
 * prep time, delivery to each saved address, deals, dishes with prices and diet labels) and picks
 * one. Step 2: it matches the dishes and options on that restaurant's full menu. Both answers are
 * checked against the data before use.
 */
/** The customer's cart as the app sends it (prices are only shown to the AI; the order is re-priced from the menu). */
export type CartIn = { restaurantId: string; restaurantName: string; lines: { name: string; quantity: number; summary: string[]; note: string | null; unitCents: number }[] };

function cartText(cart: CartIn | null, currency: string) {
  if (!cart?.lines.length) return null;
  return [`From ${cart.restaurantName}:`, ...cart.lines.map((l) => `- ${l.quantity} × ${l.name}${l.summary.length || l.note ? ` (${[...l.summary, l.note].filter(Boolean).join(", ")})` : ""}, ${fmtMoney(l.unitCents, currency)} each`)].join("\n");
}

/** "Mr. Foodies, 20 Dec: \"Best smash in Hamra\"" for each public reel of a dish (newest first). */
function videoText(reels: { publishedAt: Date | null; caption: string | null; creator: { displayName: string } | null }[]) {
  if (!reels.length) return null;
  const shown = reels.slice(0, 3).map((v) => `${v.creator ? `creator ${v.creator.displayName}` : "the restaurant"}${v.publishedAt ? `, ${v.publishedAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Beirut" })}` : ""}${v.caption ? `: "${v.caption.replace(/\s+/g, " ").slice(0, 80)}"` : ""}`);
  return `${reels.length} (${shown.join("; ")}${reels.length > 3 ? "; …" : ""})`;
}

export async function voiceOrder(text: string, blockedIds: string[] = [], gps: { lat: number; lng: number } | null = null, history: Turn[] = [], cart: CartIn | null = null) {
  const said = text.trim().slice(0, MAX_SMART_TEXT);
  if (!said) throw new SmartSearchError("Say what you'd like to order");
  if (!smartSearchConfigured()) throw new SmartSearchError("Voice ordering isn't set up yet");

  const [user, here, settings] = await Promise.all([getCurrentUser(), customerLocation(), getSettings()]);
  const addresses = user ? await prisma.customerAddress.findMany({ where: { userId: user.id, latitude: { not: null }, longitude: { not: null } }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }], take: 10 }) : [];
  // Places to deliver to: saved addresses first (the default one first), then the location set in the app.
  const places = [
    ...addresses.map((a, i) => ({ key: `a${i + 1}`, label: a.label, detail: `${[a.area, a.address].filter(Boolean).join(", ")}${a.isDefault ? "; default" : ""}`, addressId: a.id as string | null, point: { lat: a.latitude!, lng: a.longitude! } })),
    // Their position right now (sent when they said "near me"), else the location set in the app.
    ...(gps
      ? [{ key: "here", label: "your current location", detail: `from GPS now${addresses.length ? "" : "; default"}`, addressId: null, point: gps }]
      : here
        ? [{ key: "here", label: "your current location", detail: `${here.label}${addresses.length ? "" : "; default"}`, addressId: null, point: { lat: here.lat, lng: here.lng } }]
        : []),
  ];

  const now = new Date();
  // Every live restaurant, open or not: customers also ask "is it open?" or "when does it open?".
  const all = await prisma.restaurant.findMany({
    where: { status: "ACTIVE", agreementAcceptedAt: { not: null }, ...(blockedIds.length ? { id: { notIn: blockedIds } } : {}) },
    select: { id: true, displayName: true, description: true, cuisine: true, area: true, address: true, phone: true, slug: true, currency: true, openingHours: true, orderingEnabled: true, ratingAvg: true, ratingCount: true, avgPrepMinutes: true, pickupEnabled: true, deliveryEnabled: true, minOrderCents: true, latitude: true, longitude: true, deliveryZones: true },
    orderBy: { displayName: "asc" },
    take: 200,
  });
  if (!all.length) throw new SmartSearchError("No restaurant is taking orders right now. Try again later.");
  const isOpen = (r: (typeof all)[number]) => r.orderingEnabled && isOpenAt(r.openingHours as OpeningHours, now) !== false;
  const ids = all.map((r) => r.id);
  const [dishes, deals, reels, orders] = await Promise.all([
    prisma.menuItem.findMany({
      where: { restaurantId: { in: ids }, ...LIVE_DISH, available: true },
      select: { id: true, restaurantId: true, name: true, description: true, ingredients: true, allergens: true, priceCents: true, dietaryLabels: true, ratingAvg: true, ratingCount: true, customizations: { select: { group: { select: { name: true, options: { where: { available: true }, select: { name: true, priceDeltaCents: true }, take: 8 } } } }, take: 4 } },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    liveDeals(ids, { cached: true }),
    prisma.reel.findMany({ where: { ...publicReelWhere, restaurantId: { in: ids } }, orderBy: { publishedAt: "desc" }, take: 500, select: { menuItemId: true, publishedAt: true, caption: true, creator: { select: { displayName: true } } } }),
    user ? prisma.order.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 3, select: { reference: true, status: true, fulfillment: true, totalCents: true, currency: true, createdAt: true, restaurant: { select: { displayName: true, phone: true } }, items: { select: { name: true, quantity: true, specialInstructions: true, customizations: { select: { optionName: true } } }, take: 12 } } }) : [],
  ]);
  const orderLines = orders.map((o) => `- ${o.reference} from ${o.restaurant.displayName}: ${o.status.replace(/_/g, " ").toLowerCase()}, ${o.fulfillment.toLowerCase()}, total ${fmtMoney(o.totalCents, o.currency)}, placed ${o.createdAt.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" })}${o.restaurant.phone ? `, restaurant phone ${o.restaurant.phone}` : ""}; items: ${o.items.map((i) => `${i.quantity} ${i.name}${i.customizations.length || i.specialInstructions ? ` (${[...i.customizations.map((c) => c.optionName), i.specialInstructions].filter(Boolean).join(", ")})` : ""}`).join(", ")}`);
  const dishName = new Map(dishes.map((d) => [d.id, d.name]));
  const list: VoiceRestaurant[] = all.map((r) => ({
    id: r.id,
    name: r.displayName,
    cuisine: r.cuisine,
    area: r.area,
    currency: r.currency,
    rating: r.ratingAvg,
    reviews: r.ratingCount,
    prepMinutes: r.avgPrepMinutes,
    open: isOpen(r),
    hoursToday: hoursToday(r.openingHours as OpeningHours, now),
    address: r.address,
    phone: r.phone,
    about: r.description ? r.description.slice(0, 160) : null,
    pickup: r.pickupEnabled,
    minOrderCents: r.minOrderCents,
    delivers: r.deliveryEnabled && normalizeZones(r.deliveryZones).length > 0 && r.latitude != null,
    // A free-delivery deal means nothing at a pickup-only restaurant.
    deals: (deals.get(r.id) ?? []).filter((d) => d.kind !== "FREE_DELIVERY" || (r.deliveryEnabled && normalizeZones(r.deliveryZones).length > 0)).map((d) => {
      const x = dealText(d, r.currency, d.menuItemId ? dishName.get(d.menuItemId) ?? null : null);
      return x.k.replace(/\{(\w+)\}/g, (_, k) => String(x.v[k] ?? ""));
    }),
    delivery: Object.fromEntries(
      places.map((p) => {
        const q = r.deliveryEnabled ? quoteDelivery(r, p.point) : null;
        return [p.key, q?.deliverable && q.km != null ? { feeCents: q.feeCents ?? 0, km: q.km, minutes: deliveryMinutes(r.avgPrepMinutes, q.km) } : null];
      }),
    ),
    dishes: dishes
      .filter((d) => d.restaurantId === r.id)
      .slice(0, 80)
      .map((d) => ({
        name: d.name,
        priceCents: d.priceCents,
        dietary: d.dietaryLabels,
        rating: d.ratingAvg,
        reviews: d.ratingCount,
        about: d.description ? d.description.slice(0, 120) : null,
        ingredients: d.ingredients ? d.ingredients.slice(0, 160) : null,
        allergens: d.allergens ? d.allergens.slice(0, 100) : null,
        videos: videoText(reels.filter((v) => v.menuItemId === d.id)),
        options: d.customizations.map(({ group: g }) => `${g.name}: ${g.options.map((o) => (o.priceDeltaCents ? `${o.name} (+${fmtMoney(o.priceDeltaCents, r.currency)})` : o.name)).join("/")}`),
      })),
  }));
  const nowText = now.toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

  const pick = (await ask(pickRestaurantPrompt(list, places, settings.lbpPerUsd, nowText, orderLines, settings.supportEmail, { name: user?.name?.trim().split(/\s+/)[0] || null, cart: cartText(cart, all.find((r) => r.id === cart?.restaurantId)?.currency ?? "USD") }), said, PICK_RESTAURANT_SCHEMA, history, "medium")) as { intent?: unknown; answer?: unknown; restaurant?: unknown; fulfillment?: unknown; place?: unknown; reason?: unknown; unmet?: unknown; needLocation?: unknown };
  // "Near me" without a fresh position: the phone gets one and asks again.
  if (pick.needLocation === true && !gps) return { needLocation: true as const };
  const named = all.find((x) => x.id === pick.restaurant) ?? null;
  // A question: answer it, with a link to the restaurant it's about.
  if (pick.intent !== "ORDER") {
    const answer = typeof pick.answer === "string" ? pick.answer.trim().slice(0, 700) : "";
    if (!answer) throw new SmartSearchError("I didn't get that. Try asking another way.");
    return { answer, restaurant: named ? { slug: named.slug, name: named.displayName } : null };
  }
  const r = named;
  if (r && !isOpen(r)) throw new SmartSearchError(`${r.displayName} isn't taking orders right now. ${hoursToday(r.openingHours as OpeningHours, now) === "closed today" ? "It's closed today." : `Today's hours: ${hoursToday(r.openingHours as OpeningHours, now)}.`}`);
  if (!r) throw new SmartSearchError(typeof pick.reason === "string" && pick.reason ? pick.reason.slice(0, 200) : "I couldn't find a restaurant for that. Try naming the restaurant or the dish.");
  const facts = list.find((x) => x.id === r.id)!;
  const unmet = Array.isArray(pick.unmet) ? pick.unmet.filter((u): u is string => typeof u === "string" && !!u.trim()).map((u) => u.trim().slice(0, 300)).slice(0, 5) : [];

  // How to get it: only what the restaurant offers, and delivery only to a place it reaches.
  let fulfillment: "DELIVERY" | "PICKUP" | null = pick.fulfillment === "PICKUP" && r.pickupEnabled ? "PICKUP" : pick.fulfillment === "DELIVERY" && r.deliveryEnabled ? "DELIVERY" : null;
  const place = places.find((p) => p.key === pick.place) ?? null;
  let addressId: string | null = null;
  if (fulfillment === "DELIVERY" && place) {
    if (facts.delivery[place.key]) addressId = place.addressId;
    else unmet.push(`${r.displayName} doesn't deliver to ${place.label}`);
  }
  if (fulfillment === "DELIVERY" && place && !facts.delivery[place.key]) fulfillment = null;
  // "Near me" with no word on how: deliver to that spot when the restaurant reaches it.
  const gpsSpot = gps ? places.find((p) => p.key === "here") : null;
  let spot = fulfillment === "DELIVERY" ? place : null;
  if (!fulfillment && !place && gpsSpot && r.deliveryEnabled && facts.delivery.here) {
    fulfillment = "DELIVERY";
    spot = gpsSpot;
  }

  const items = await prisma.menuItem.findMany({
    where: { restaurantId: r.id, ...LIVE_DISH, available: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    take: 400,
    include: { customizations: { orderBy: { sortOrder: "asc" }, include: { group: { include: { options: { orderBy: { sortOrder: "asc" } } } } } } },
  });
  const menu: VoiceMenuItem[] = items.map((m) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    priceCents: m.priceCents,
    dietary: m.dietaryLabels,
    groups: m.customizations.map(({ group: g }) => ({ id: g.id, name: g.name, type: g.type, required: g.required, minSelect: g.minSelect, maxSelect: g.maxSelect, options: g.options.map((o) => ({ id: o.id, name: o.name, priceDeltaCents: o.priceDeltaCents, available: o.available })) })),
  }));
  const result = buildVoiceLines(await ask(orderLinesPrompt(r.displayName, menu, r.currency, orderLines, cart?.restaurantId === r.id ? cartText(cart, r.currency) : null), said, ORDER_LINES_SCHEMA, history), menu);
  if (!result.lines.length) {
    // Nothing could be added: answer instead of failing (the first step wrote a follow-up question for this).
    const follow = typeof pick.answer === "string" && pick.answer.trim() ? pick.answer.trim() : `What would you like from ${r.displayName}?`;
    const arabic = /[\u0600-\u06FF]/.test(said);
    const gap = result.missing.length ? (arabic ? `ما في ${result.missing.join("، ")} عند ${r.displayName}. ` : `${r.displayName} doesn't have ${result.missing.join(", ")}. `) : "";
    return { answer: gap + follow, restaurant: { slug: r.slug, name: r.displayName } };
  }
  const images = await getMainImages(result.lines.map((l) => l.menuItemId));
  return {
    restaurant: { id: r.id, slug: r.slug, name: r.displayName, currency: r.currency },
    lines: result.lines.map((l) => ({ ...l, imageUrl: images.get(l.menuItemId)?.thumbUrl ?? null, reelId: null })),
    missing: result.missing,
    picked: result.picked,
    reason: typeof pick.reason === "string" ? pick.reason.slice(0, 240) : "",
    unmet,
    checkout: { fulfillment, addressId, point: fulfillment === "DELIVERY" && spot?.key === "here" ? spot.point : null },
  };
}
