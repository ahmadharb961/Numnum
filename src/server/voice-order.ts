import "server-only";
import { preorderHours } from "@/lib/preorder";
import { basePrice, weightGroup } from "@/lib/weight";

const withWeight = (d: Parameters<typeof weightGroup>[0]) => { const w = weightGroup(d); return w ? [w] : []; };
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "./db";
import { LIVE_DISH } from "./dish-visibility";
import { realPhone } from "@/lib/phone";
import { getMainImages } from "./menu";
import { SmartSearchError, smartSearchConfigured } from "./smart-search";
import { MAX_SMART_TEXT } from "@/lib/smart-search";
import { buildVoiceLines, ORDER_LINES_SCHEMA, orderLinesPrompt, orderProblems, PICK_RESTAURANT_SCHEMA, pickRestaurantPrompt, readUnderstood, UNDERSTAND_SCHEMA, understandPrompt, type VoiceMenuItem, type VoiceRestaurant } from "@/lib/voice-order";
import { hoursToday, isOpenAt, type OpeningHours } from "@/lib/hours";
import { formatMoney as fmtMoney } from "@/lib/money";
import { distanceKm, normalizeZones, quoteDelivery } from "@/lib/geo";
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

/** Which Claude model makes Ask numnum's decisions (answer, restaurant, cart lines): ASK_AI_MODEL in the hosting settings, "sonnet" for higher quality, otherwise Haiku (fastest, cheapest). The search step always uses Haiku. */
/** Up to this many restaurants, every one is shown with its menu and the search step is skipped. */
const SMALL_CATALOG = 25;

export function askModel(setting = process.env.ASK_AI_MODEL): "claude-sonnet-5-5" | "claude-haiku-5-5" {
  return setting?.trim().toLowerCase() === "sonnet" ? "claude-sonnet-5-5" : "claude-haiku-5-5";
}

async function ask(system: string, text: string, schema: Record<string, unknown>, history: Turn[] = [], effort: "low" | "medium" | "high" = "low", model: string = askModel()): Promise<unknown> {
  try {
    const msg = await new Anthropic().messages.create({
      model,
      max_tokens: 8000,
      // No thinking: Ask numnum must reply within a few seconds. The rules and examples carry the judgement.
      // (Sonnet 5.5 can't switch thinking off; it keeps its default there.)
      ...(model.includes("haiku") ? { thinking: { type: "disabled" as const } } : {}),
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
  // Every live restaurant, open or not (customers also ask "is it open?"). Only light fields here:
  // with thousands of restaurants, menus are searched below instead of all sent to the AI.
  const [all, orders] = await Promise.all([
    prisma.restaurant.findMany({
      where: { status: "ACTIVE", agreementAcceptedAt: { not: null }, ...(blockedIds.length ? { id: { notIn: blockedIds } } : {}) },
      select: { id: true, displayName: true, description: true, cuisine: true, area: true, address: true, phone: true, slug: true, currency: true, openingHours: true, orderingEnabled: true, ratingAvg: true, ratingCount: true, avgPrepMinutes: true, pickupEnabled: true, deliveryEnabled: true, minOrderCents: true, latitude: true, longitude: true, deliveryZones: true, preorderEnabled: true, preorderNoticeHours: true },
      orderBy: { displayName: "asc" },
      take: 5000,
    }),
    user ? prisma.order.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 3, select: { reference: true, status: true, fulfillment: true, totalCents: true, currency: true, createdAt: true, restaurantId: true, restaurant: { select: { displayName: true, phone: true } }, items: { select: { name: true, quantity: true, specialInstructions: true, customizations: { select: { optionName: true } } }, take: 12 } } }) : [],
  ]);
  if (!all.length) throw new SmartSearchError("No restaurant is taking orders right now. Try again later.");
  const isOpen = (r: (typeof all)[number]) => r.orderingEnabled && isOpenAt(r.openingHours as OpeningHours, now) !== false;
  const ids = all.map((r) => r.id);
  const orderLines = orders.map((o, i) => `- ${i === 0 ? "LAST ORDER (most recent, this is \"last time\"): " : "Earlier order: "}${o.reference} from ${o.restaurant.displayName}: ${o.status.replace(/_/g, " ").toLowerCase()}, ${o.fulfillment.toLowerCase()}, total ${fmtMoney(o.totalCents, o.currency)}, placed ${o.createdAt.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" })}${realPhone(o.restaurant.phone) ? `, restaurant phone ${o.restaurant.phone}` : ""}; items: ${o.items.map((i) => `${i.quantity} ${i.name}${i.customizations.length || i.specialInstructions ? ` (${[...i.customizations.map((c) => c.optionName), i.specialInstructions].filter(Boolean).join(", ")})` : ""}`).join(", ")}`);

  // Step 0: what to look for (dish words in every language, restaurants they mean). With few
  // restaurants every one is shown with its menu, so this step is skipped (about a second faster).
  const small = all.length <= SMALL_CATALOG;
  const u = small ? { terms: [] as string[], restaurants: [] as string[], browse: true } : readUnderstood(await ask(understandPrompt(cart?.restaurantName ?? null, [...new Set(orders.map((o) => o.restaurant.displayName))]), said, UNDERSTAND_SCHEMA, history, "low", "claude-haiku-5-5"));

  // Delivery to each place, for every restaurant (cheap: distance and zones only).
  const quotes = new Map(
    all.map((r) => [
      r.id,
      Object.fromEntries(
        places.map((p) => {
          const q = r.deliveryEnabled ? quoteDelivery(r, p.point) : null;
          return [p.key, q?.deliverable && q.km != null ? { feeCents: q.feeCents ?? 0, km: q.km, minutes: deliveryMinutes(r.avgPrepMinutes, q.km) } : null];
        }),
      ) as Record<string, { feeCents: number; km: number; minutes: number } | null>,
    ]),
  );
  const reaches = (id: string) => Object.values(quotes.get(id) ?? {}).some(Boolean);

  // Dishes matching what they asked for: first among open restaurants that reach them (what they
  // can actually order), then, if that finds little, everywhere (e.g. "does anyone have warak enab?").
  const dishWhere = (restaurantIds: string[]) => ({ restaurantId: { in: restaurantIds }, ...LIVE_DISH, available: true, OR: u.terms.flatMap((t) => [{ name: { contains: t, mode: "insensitive" as const } }, { description: { contains: t, mode: "insensitive" as const } }, { ingredients: { contains: t, mode: "insensitive" as const } }]) });
  const dishSelect = { id: true, restaurantId: true, name: true, description: true, ingredients: true } as const;
  const home = places[0]?.point ?? null;
  const pickupNear = (r: (typeof all)[number]) => r.pickupEnabled && (!home || (r.latitude != null && r.longitude != null && distanceKm(home, { lat: r.latitude, lng: r.longitude }) <= 15));
  const nearby = all.filter((r) => isOpen(r) && (reaches(r.id) || pickupNear(r))).map((r) => r.id);
  let matches = u.terms.length && nearby.length ? await prisma.menuItem.findMany({ where: dishWhere(nearby), select: dishSelect, take: 800 }) : [];
  if (u.terms.length && matches.length < 40) {
    const elsewhere = ids.filter((id) => !nearby.includes(id));
    if (elsewhere.length) matches = [...matches, ...(await prisma.menuItem.findMany({ where: dishWhere(elsewhere), select: dishSelect, take: 400 }))];
  }
  const dishScore = new Map(
    matches.map((d) => {
      const name = d.name.toLowerCase();
      const rest = `${d.description ?? ""} ${d.ingredients ?? ""}`.toLowerCase();
      return [d.id, u.terms.reduce((n, t) => n + (name.includes(t) ? 3 : rest.includes(t) ? 1 : 0), 0)];
    }),
  );
  const bestDish = new Map<string, number>();
  for (const d of matches) bestDish.set(d.restaurantId, Math.max(bestDish.get(d.restaurantId) ?? 0, dishScore.get(d.id) ?? 0));

  // Rank restaurants: the ones they named, their cart and past orders, then the best dish matches,
  // then open restaurants that reach them, with good ratings.
  const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const mentioned = new Set(all.filter((r) => u.restaurants.some((n) => norm(r.displayName).includes(norm(n)) || norm(n).includes(norm(r.displayName)))).map((r) => r.id));
  const past = new Set(orders.map((o) => o.restaurantId));
  const score = (r: (typeof all)[number]) =>
    (mentioned.has(r.id) ? 1000 : 0) + (r.id === cart?.restaurantId ? 500 : 0) + (past.has(r.id) ? 20 : 0) + (bestDish.has(r.id) ? 30 + bestDish.get(r.id)! : 0) + (isOpen(r) ? 8 : 0) + (reaches(r.id) ? 6 : 0) + (r.ratingAvg / 5) * Math.min(r.ratingCount, 30) / 10;
  const ranked = [...all].sort((a, b) => score(b) - score(a));
  const focused = !u.browse && (mentioned.size > 0 || bestDish.size > 0);
  const chosen = small ? ranked : ranked.slice(0, focused ? Math.min(12, Math.max(mentioned.size + bestDish.size + 3, 6)) : 12);
  const chosenIds = chosen.map((r) => r.id);

  // Which dishes of each chosen restaurant the AI sees: the matches first, then its best dishes
  // (more for the restaurant they named or ordered from, so "what else do they have?" works).
  const light = await prisma.menuItem.findMany({
    where: { restaurantId: { in: chosenIds }, ...LIVE_DISH, available: true },
    select: { id: true, restaurantId: true, name: true },
    orderBy: [{ ratingCount: "desc" }, { sortOrder: "asc" }],
    take: 6000,
  });
  // Dishes in their cart and in their recent orders are always shown, so "remove the fries" and
  // "same as last time" find them even on a long menu.
  const wanted = new Set([...(cart?.lines ?? []).map((l) => l.name.toLowerCase()), ...orders.flatMap((o) => o.items.map((i) => i.name.toLowerCase()))]);
  const pinned = new Set(light.filter((d) => wanted.has(d.name.toLowerCase())).map((d) => d.id));
  const dishIds: string[] = [];
  for (const [rank, r] of chosen.entries()) {
    const own = light.filter((d) => d.restaurantId === r.id).map((d) => d.id);
    const hit = [...new Set([...own.filter((id) => pinned.has(id)), ...own.filter((id) => dishScore.has(id)).sort((a, b) => dishScore.get(b)! - dishScore.get(a)!).slice(0, 12)])];
    // The 3 best matches show more of their menu; the dish step always sees the full menu.
    const room = small || mentioned.has(r.id) || r.id === cart?.restaurantId ? 45 : rank < 3 ? 20 : past.has(r.id) ? 15 : u.browse || !hit.length ? 8 : 3;
    dishIds.push(...new Set([...hit, ...own.filter((id) => !hit.includes(id)).slice(0, room)]));
  }
  const [dishes, deals, reels] = await Promise.all([
    prisma.menuItem.findMany({
      where: { id: { in: dishIds } },
      select: { id: true, restaurantId: true, name: true, description: true, ingredients: true, allergens: true, priceCents: true, dietaryLabels: true, ratingAvg: true, ratingCount: true, preorderOnly: true, soldByWeight: true, weightGrams: true, customizations: { orderBy: { sortOrder: "asc" }, select: { group: { select: { id: true, name: true, type: true, required: true, minSelect: true, maxSelect: true, options: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, priceDeltaCents: true, available: true } } } } } } },
    }),
    liveDeals(chosenIds, { cached: true }),
    prisma.reel.findMany({ where: { ...publicReelWhere, menuItemId: { in: dishIds } }, orderBy: { publishedAt: "desc" }, take: 500, select: { menuItemId: true, publishedAt: true, caption: true, creator: { select: { displayName: true } } } }),
  ]);
  const order = new Map(dishIds.map((id, i) => [id, i]));
  dishes.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const dishName = new Map(dishes.map((d) => [d.id, d.name]));
  // One shared menu for every dish shown: "d12" is menu[11], so the reply can put any of them in the cart.
  const menu: VoiceMenuItem[] = dishes.map((d) => ({
    id: d.id,
    name: d.name,
    description: d.description,
    // Sold by weight: the required "Weight" choice carries the price.
    priceCents: basePrice(d),
    dietary: d.dietaryLabels,
    groups: [...withWeight(d), ...d.customizations.map(({ group: g }) => ({ id: g.id, name: g.name, type: g.type, required: g.required, minSelect: g.minSelect, maxSelect: g.maxSelect, options: g.options }))],
  }));
  const ref = new Map(dishes.map((d, i) => [d.id, `d${i + 1}`]));
  const menuById = new Map(menu.map((m) => [m.id, m]));
  const list: VoiceRestaurant[] = chosen.map((r) => ({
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
    phone: realPhone(r.phone),
    about: r.description ? r.description.slice(0, 160) : null,
    pickup: r.pickupEnabled,
    minOrderCents: r.minOrderCents,
    delivers: r.deliveryEnabled && normalizeZones(r.deliveryZones).length > 0 && r.latitude != null,
    // A free-delivery deal means nothing at a pickup-only restaurant.
    deals: (deals.get(r.id) ?? []).filter((d) => d.kind !== "FREE_DELIVERY" || (r.deliveryEnabled && normalizeZones(r.deliveryZones).length > 0)).map((d) => {
      const x = dealText(d, r.currency, d.menuItemId ? dishName.get(d.menuItemId) ?? null : null);
      return x.k.replace(/\{(\w+)\}/g, (_, k) => String(x.v[k] ?? ""));
    }),
    delivery: quotes.get(r.id)!,
    dishes: dishes
      .filter((d) => d.restaurantId === r.id)
      .map((d) => ({
        ref: ref.get(d.id)!,
        groups: menuById.get(d.id)!.groups,
        name: d.name,
        priceCents: d.priceCents,
        dietary: d.dietaryLabels,
        rating: d.ratingAvg,
        reviews: d.ratingCount,
        about: d.description ? d.description.slice(0, 120) : null,
        ingredients: d.ingredients ? d.ingredients.slice(0, 160) : null,
        allergens: d.allergens ? d.allergens.slice(0, 100) : null,
        videos: videoText(reels.filter((v) => v.menuItemId === d.id)),
        preorderHours: preorderHours(d, r),
        perKg: d.soldByWeight && d.weightGrams.length > 0,
      })),
  }));
  const nowText = now.toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Beirut" });

  const pickPrompt = pickRestaurantPrompt(list, places, settings.lbpPerUsd, nowText, orderLines, settings.supportEmail, { shown: list.length, total: all.length, name: user && !user.roles.includes("RESTAURANT") && !user.roles.includes("ADMIN") ? user.name?.trim().split(/\s+/)[0] || null : null, cart: cartText(cart, all.find((r) => r.id === cart?.restaurantId)?.currency ?? "USD") });
  type Pick = { plan?: unknown; mains?: unknown; budget?: unknown; intent?: unknown; answer?: unknown; restaurant?: unknown; fulfillment?: unknown; place?: unknown; reason?: unknown; unmet?: unknown; needLocation?: unknown };
  let pick = (await ask(pickPrompt, said, PICK_RESTAURANT_SCHEMA, history, "low")) as Pick;
  // Delivery first: when they leave the choice to us and didn't ask for pickup, a restaurant that
  // can't deliver to them gets one second look, if another open restaurant shown can.
  {
    const chosenFacts = list.find((x) => x.id === pick.restaurant);
    const reaches = (f: VoiceRestaurant) => places.some((p) => f.delivery[p.key]);
    if (pick.intent === "ORDER" && pick.fulfillment !== "PICKUP" && typeof pick.mains === "number" && pick.mains > 0 && chosenFacts && !mentioned.has(chosenFacts.id) && !reaches(chosenFacts) && list.some((f) => f.open && reaches(f))) {
      const again = (await ask(pickPrompt, `${said}\n\n(${chosenFacts.name} can't deliver to them. Choose a restaurant that delivers to them, and plan the order again.)`, PICK_RESTAURANT_SCHEMA, history, "low")) as Pick;
      const f = list.find((x) => x.id === again.restaurant);
      if (again.intent === "ORDER" && f && reaches(f)) pick = again;
    }
  }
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
  if (!r) {
    // No restaurant fits: say why in their words instead of an error.
    const why = [pick.answer, pick.reason, ...(Array.isArray(pick.unmet) ? pick.unmet : [])].find((x): x is string => typeof x === "string" && !!x.trim());
    return { answer: why ? why.trim().slice(0, 700) : /[\u0600-\u06FF]/.test(said) ? "ما لقيت مطعم بيناسب طلبك. فيك تسمّيلي المطعم أو الأكلة؟" : "I couldn't find a restaurant that fits. Could you name the restaurant or the dish?", restaurant: null };
  }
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

  // Step 2: the dishes, from the chosen restaurant's full menu.
  const items = await prisma.menuItem.findMany({
    where: { restaurantId: r.id, ...LIVE_DISH, available: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    take: 400,
    include: { menuCategory: { select: { name: true } }, customizations: { orderBy: { sortOrder: "asc" }, include: { group: { include: { options: { orderBy: { sortOrder: "asc" } } } } } } },
  });
  const fullMenu: VoiceMenuItem[] = items.map((m) => ({
    id: m.id,
    name: m.name,
    description: m.description,
    priceCents: basePrice(m),
    dietary: m.dietaryLabels,
    section: m.menuCategory?.name ?? null,
    groups: [...withWeight(m), ...m.customizations.map(({ group: g }) => ({ id: g.id, name: g.name, type: g.type, required: g.required, minSelect: g.minSelect, maxSelect: g.maxSelect, options: g.options.map((o) => ({ id: o.id, name: o.name, priceDeltaCents: o.priceDeltaCents, available: o.available })) }))],
  }));
  const plan = typeof pick.plan === "string" && pick.plan.trim() ? pick.plan.trim().slice(0, 500) : null;
  const linesPrompt = orderLinesPrompt(r.displayName, fullMenu, r.currency, orderLines, cart?.restaurantId === r.id ? cartText(cart, r.currency) : null, plan);
  let result = buildVoiceLines(await ask(linesPrompt, said, ORDER_LINES_SCHEMA, history, "low"), fullMenu);
  // Code checks the counting and the maths; one correction pass if something is off.
  const mains = typeof pick.mains === "number" && Number.isFinite(pick.mains) ? Math.max(0, Math.min(60, Math.round(pick.mains))) : 0;
  const budgetCents = typeof pick.budget === "number" && Number.isFinite(pick.budget) && pick.budget > 0 ? Math.round(pick.budget * 100) : 0;
  const feeCents = fulfillment === "DELIVERY" && spot ? facts.delivery[spot.key]?.feeCents ?? 0 : 0;
  const problems = result.lines.length ? orderProblems(result.lines, fullMenu, mains, budgetCents, feeCents, r.currency) : [];
  if (problems.length) {
    const fixed = buildVoiceLines(await ask(linesPrompt, `${said}\n\n(Your first order was: ${result.lines.map((l) => `${l.quantity} ${l.name}`).join(", ")}. Problems: ${problems.join(" ")} Return the corrected complete order.)`, ORDER_LINES_SCHEMA, history, "low"), fullMenu);
    if (fixed.lines.length && orderProblems(fixed.lines, fullMenu, mains, budgetCents, feeCents, r.currency).length <= problems.length) result = fixed;
  }
  if (!result.lines.length) {
    // Nothing could be added: answer instead of failing (the first step wrote a follow-up question for this).
    // The first step's follow-up is already in their language; only without one, say it plainly.
    const follow = typeof pick.answer === "string" && pick.answer.trim() ? pick.answer.trim() : null;
    const arabic = /[\u0600-\u06FF]/.test(said);
    const fallback = arabic ? `شو بدك من ${r.displayName}؟` : `What would you like from ${r.displayName}?`;
    return { answer: follow ?? fallback, restaurant: { slug: r.slug, name: r.displayName } };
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
