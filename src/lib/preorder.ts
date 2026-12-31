// Pre-orders: a restaurant that takes them marks some dishes "pre-order only". An order with such a
// dish is delivered (or picked up) in a 1-hour slot the customer picks, at least the restaurant's
// notice away (3 hours to 3 days), within its opening hours, up to a week ahead. Times are Beirut time.
import { isOpenAt, TIMEZONE, type OpeningHours } from "./hours";

export const NOTICE_HOURS = [3, 6, 12, 24, 48, 72] as const;
export const MIN_NOTICE_HOURS = 3;
export const MAX_NOTICE_HOURS = 72;
/** How far ahead a customer can book. */
export const BOOK_DAYS_AHEAD = 7;
const HOUR = 3600_000;

export function clampNotice(h: unknown): number {
  const n = Math.round(Number(h));
  if (!Number.isFinite(n)) return 24;
  return Math.min(MAX_NOTICE_HOURS, Math.max(MIN_NOTICE_HOURS, n));
}

/** The dish's notice in hours when it is ordered ahead, or null (an order-now dish). */
export function preorderHours(item: { preorderOnly: boolean }, restaurant: { preorderEnabled: boolean; preorderNoticeHours: number }): number | null {
  return item.preorderOnly && restaurant.preorderEnabled ? clampNotice(restaurant.preorderNoticeHours) : null;
}

/** "3h", "24h", "2 days": for "Ready in …" and "… notice" (translation key + value). */
export function noticeText(hours: number): { k: string; v: { n: number } } {
  return hours <= 24 ? { k: "{n}h", v: { n: hours } } : { k: "{n} days", v: { n: Math.round(hours / 24) } };
}

/** Beirut hour (0-23) of a moment. */
function beirutHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, hour: "2-digit", hourCycle: "h23" }).format(d));
}

/**
 * A slot is bookable when the restaurant is open for the whole hour (or, with no hours set, 09:00-21:00),
 * and never through the night: even a place open around the clock delivers pre-orders 08:00-23:00.
 */
function slotOpen(start: Date, hours: OpeningHours | null | undefined): boolean {
  const h = beirutHour(start);
  const known = isOpenAt(hours, start);
  if (known === null) return h >= 9 && h < 21;
  return h >= 8 && h < 23 && known && isOpenAt(hours, new Date(start.getTime() + HOUR - 60_000)) !== false;
}

/** Every bookable slot start, earliest first. */
export function preorderSlots(hours: OpeningHours | null | undefined, noticeHours: number, now: Date = new Date()): Date[] {
  const earliest = now.getTime() + clampNotice(noticeHours) * HOUR;
  // Beirut is a whole number of hours from UTC, so a whole UTC hour is a whole Beirut hour.
  let t = Math.ceil(earliest / HOUR) * HOUR;
  const last = now.getTime() + BOOK_DAYS_AHEAD * 24 * HOUR;
  const out: Date[] = [];
  for (; t <= last; t += HOUR) {
    const d = new Date(t);
    if (slotOpen(d, hours)) out.push(d);
  }
  return out;
}

/** Whether a slot start the customer sent is one they could book (a few minutes' grace for slow checkouts). */
export function isBookableSlot(start: Date, hours: OpeningHours | null | undefined, noticeHours: number, now: Date = new Date()): boolean {
  if (Number.isNaN(start.getTime()) || start.getTime() % HOUR !== 0) return false;
  const grace = 10 * 60_000;
  return preorderSlots(hours, noticeHours, new Date(now.getTime() - grace)).some((s) => s.getTime() === start.getTime());
}

/** "Fri 2 Jan · 13:00 – 14:00" in the reader's language, Beirut time. */
export function slotLabel(start: Date | string, locale = "en"): string {
  const d = typeof start === "string" ? new Date(start) : start;
  const end = new Date(d.getTime() + HOUR);
  const loc = locale === "ar" ? "ar-LB-u-nu-latn" : "en-GB";
  const day = new Intl.DateTimeFormat(loc, { timeZone: TIMEZONE, weekday: "short", day: "numeric", month: "short" }).format(d);
  const time = (x: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(x);
  return `${day} · ${time(d)} – ${time(end)}`;
}

/** The Beirut calendar day of a moment, "2027-01-02", for grouping slots and orders by day. */
export function beirutDay(d: Date | string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(typeof d === "string" ? new Date(d) : d);
}

/** The moment today ends in Beirut (next midnight): pre-orders after it are "upcoming". */
export function endOfBeirutDay(now: Date = new Date()): Date {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  const passed = (Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second)) * 1000 + now.getMilliseconds();
  return new Date(now.getTime() - passed + 24 * 3600_000);
}
