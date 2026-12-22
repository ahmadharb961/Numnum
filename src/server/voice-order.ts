import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "./db";
import { LIVE_DISH } from "./dish-visibility";
import { getMainImages } from "./menu";
import { SmartSearchError, smartSearchConfigured } from "./smart-search";
import { MAX_SMART_TEXT } from "@/lib/smart-search";
import { buildVoiceLines, ORDER_LINES_SCHEMA, orderLinesPrompt, PICK_RESTAURANT_SCHEMA, pickRestaurantPrompt, type VoiceMenuItem, type VoiceRestaurant } from "@/lib/voice-order";
import { isOpenAt, type OpeningHours } from "@/lib/hours";
import { quoteDelivery } from "@/lib/geo";
import { dealText } from "@/lib/deals";
import { getCurrentUser } from "./auth";
import { customerLocation } from "./location";
import { getSettings } from "./settings";
import { liveDeals } from "./deals";

async function ask(system: string, text: string, schema: Record<string, unknown>): Promise<unknown> {
  try {
    const msg = await new Anthropic().messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      system,
      messages: [{ role: "user", content: text }],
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
export async function voiceOrder(text: string, blockedIds: string[] = [], gps: { lat: number; lng: number } | null = null) {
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
      ? [{ key: "here", label: "Current location", detail: `from GPS now${addresses.length ? "" : "; default"}`, addressId: null, point: gps }]
      : here
        ? [{ key: "here", label: "Current location", detail: `${here.label}${addresses.length ? "" : "; default"}`, addressId: null, point: { lat: here.lat, lng: here.lng } }]
        : []),
  ];

  const now = new Date();
  const open = (
    await prisma.restaurant.findMany({
      where: { status: "ACTIVE", orderingEnabled: true, agreementAcceptedAt: { not: null }, ...(blockedIds.length ? { id: { notIn: blockedIds } } : {}) },
      select: { id: true, displayName: true, cuisine: true, area: true, slug: true, currency: true, openingHours: true, ratingAvg: true, ratingCount: true, avgPrepMinutes: true, pickupEnabled: true, deliveryEnabled: true, minOrderCents: true, latitude: true, longitude: true, deliveryZones: true },
      orderBy: { displayName: "asc" },
      take: 200,
    })
  ).filter((r) => isOpenAt(r.openingHours as OpeningHours, now) !== false);
  if (!open.length) throw new SmartSearchError("No restaurant is taking orders right now. Try again later.");
  const ids = open.map((r) => r.id);
  const [dishes, deals] = await Promise.all([
    prisma.menuItem.findMany({ where: { restaurantId: { in: ids }, ...LIVE_DISH, available: true }, select: { id: true, restaurantId: true, name: true, priceCents: true, dietaryLabels: true, ratingAvg: true, ratingCount: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    liveDeals(ids, { cached: true }),
  ]);
  const dishName = new Map(dishes.map((d) => [d.id, d.name]));
  const list: VoiceRestaurant[] = open.map((r) => ({
    id: r.id,
    name: r.displayName,
    cuisine: r.cuisine,
    area: r.area,
    currency: r.currency,
    rating: r.ratingAvg,
    reviews: r.ratingCount,
    prepMinutes: r.avgPrepMinutes,
    pickup: r.pickupEnabled,
    minOrderCents: r.minOrderCents,
    deals: (deals.get(r.id) ?? []).map((d) => {
      const x = dealText(d, r.currency, d.menuItemId ? dishName.get(d.menuItemId) ?? null : null);
      return x.k.replace(/\{(\w+)\}/g, (_, k) => String(x.v[k] ?? ""));
    }),
    delivery: Object.fromEntries(
      places.map((p) => {
        const q = r.deliveryEnabled ? quoteDelivery(r, p.point) : null;
        return [p.key, q?.deliverable && q.km != null ? { feeCents: q.feeCents ?? 0, km: q.km, minutes: deliveryMinutes(r.avgPrepMinutes, q.km) } : null];
      }),
    ),
    dishes: dishes.filter((d) => d.restaurantId === r.id).slice(0, 80).map((d) => ({ name: d.name, priceCents: d.priceCents, dietary: d.dietaryLabels, rating: d.ratingAvg, reviews: d.ratingCount })),
  }));
  const nowText = now.toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

  const pick = (await ask(pickRestaurantPrompt(list, places, settings.lbpPerUsd, nowText), said, PICK_RESTAURANT_SCHEMA)) as { restaurant?: unknown; fulfillment?: unknown; place?: unknown; reason?: unknown; unmet?: unknown; needLocation?: unknown };
  // "Near me" without a fresh position: the phone gets one and asks again.
  if (pick.needLocation === true && !gps) return { needLocation: true as const };
  const r = open.find((x) => x.id === pick.restaurant);
  if (!r) throw new SmartSearchError(typeof pick.reason === "string" && pick.reason ? pick.reason.slice(0, 200) : "I couldn't find a restaurant for that. Try naming the restaurant or the dish.");
  const facts = list.find((x) => x.id === r.id)!;
  const unmet = Array.isArray(pick.unmet) ? pick.unmet.filter((u): u is string => typeof u === "string" && !!u.trim()).map((u) => u.trim().slice(0, 160)).slice(0, 5) : [];

  // How to get it: only what the restaurant offers, and delivery only to a place it reaches.
  let fulfillment: "DELIVERY" | "PICKUP" | null = pick.fulfillment === "PICKUP" && r.pickupEnabled ? "PICKUP" : pick.fulfillment === "DELIVERY" && r.deliveryEnabled ? "DELIVERY" : null;
  const place = places.find((p) => p.key === pick.place) ?? null;
  let addressId: string | null = null;
  if (fulfillment === "DELIVERY" && place) {
    if (facts.delivery[place.key]) addressId = place.addressId;
    else unmet.push(`${r.displayName} doesn't deliver to ${place.label}`);
  }
  if (fulfillment === "DELIVERY" && place && !facts.delivery[place.key]) fulfillment = null;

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
  const result = buildVoiceLines(await ask(orderLinesPrompt(r.displayName, menu, r.currency), said, ORDER_LINES_SCHEMA), menu);
  if (!result.lines.length) throw new SmartSearchError(result.missing.length ? `${r.displayName} doesn't have ${result.missing.join(", ")}.` : `I couldn't find those dishes at ${r.displayName}. Try again.`);
  const images = await getMainImages(result.lines.map((l) => l.menuItemId));
  return {
    restaurant: { id: r.id, slug: r.slug, name: r.displayName, currency: r.currency },
    lines: result.lines.map((l) => ({ ...l, imageUrl: images.get(l.menuItemId)?.thumbUrl ?? null, reelId: null })),
    missing: result.missing,
    picked: result.picked,
    reason: typeof pick.reason === "string" ? pick.reason.slice(0, 240) : "",
    unmet,
    checkout: { fulfillment, addressId, point: fulfillment === "DELIVERY" && place?.key === "here" ? place.point : null },
  };
}
