/**
 * "Book a table" (restaurant shops): a small form that sends the booking
 * request to the shop on WhatsApp. Nothing is saved. All times are Lebanon
 * time (Asia/Beirut), whatever the visitor's own clock says.
 *
 *   bookingDays()  → today … today + 30 that still have a time to offer
 *   bookingTimes() → every 30 min inside the day's opening hours, from
 *                    now + 30 min (today), the last one 1 h before closing
 *   bookingMessage() / waLink() → the WhatsApp message and its link
 *
 * "Pause orders" and Busy mode don't matter here (booking ≠ ordering);
 * closed days / hours do.
 */
import { beirutNoon, hourRanges, DAYS, type Hours } from "../storefront/hours";

export const BOOK = {
  minPeople: 1,
  maxPeople: 20,
  daysAhead: 30, // today + 30 days
  stepMinutes: 30,
  lastBeforeClose: 60, // the last time offered is 1 h before closing
  leadMinutes: 30, // today: from now + 30 min
  nameMax: 40,
  noteMax: 140,
} as const;

const MIN = 60_000;

/** The shop has at least one open day with hours (the button needs it). */
export function hasOpenHours(hours: Hours | null | undefined): boolean {
  return !!hours && DAYS.some((d) => {
    const v = hours[d];
    return !!v?.open && ((!!v.from && !!v.to) || (!!v.from2 && !!v.to2));
  });
}

/**
 * Show "Book a table"? Restaurant mode + the owner's switch + a WhatsApp
 * number + opening hours, and not at a table (table mode). Pause / Busy
 * don't matter.
 */
export function showBookButton(
  settings: { restaurantOn: boolean; bookButtonOn: boolean } | null | undefined,
  shop: { whatsappNumber: string | null; hours: Hours | null },
  atTable: boolean,
): boolean {
  return !!settings?.restaurantOn && settings.bookButtonOn && !!shop.whatsappNumber && hasOpenHours(shop.hours) && !atTable;
}

/** Booking times (moments) of the Lebanon day today + `index`. */
export function bookingTimes(hours: Hours | null, now: number, index: number): number[] {
  if (index < 0 || index > BOOK.daysAhead) return [];
  const earliest = now + BOOK.leadMinutes * MIN;
  const out = new Set<number>();
  for (const r of hourRanges(hours, now, index, 1)) {
    const last = r.ends - BOOK.lastBeforeClose * MIN;
    for (let t = r.starts; t <= last; t += BOOK.stepMinutes * MIN) if (t >= earliest) out.add(t);
  }
  return [...out].sort((a, b) => a - b);
}

export type BookDay = { index: number; key: string; at: number; times: number[] };

const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }); // 2026-12-12

/** Every day from today to today + 30 (Lebanon), with its times; closed days have none. */
export function bookingDays(hours: Hours | null, now: number): BookDay[] {
  const out: BookDay[] = [];
  for (let i = 0; i <= BOOK.daysAhead; i++) {
    // Noon of that Lebanon day names the day safely (no midnight / clock-change edge).
    const at = beirutNoon(now, i);
    out.push({ index: i, key: dayKey.format(at), at, times: bookingTimes(hours, now, i) });
  }
  return out;
}

export const clampPeople = (n: number) => Math.min(BOOK.maxPeople, Math.max(BOOK.minPeople, Math.round(Number.isFinite(n) ? n : 1)));

/** Customer text for a message line: no control characters, one line for names, trimmed and cut. */
export function cleanText(s: string, max: number, oneLine = true): string {
  let x = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  x = oneLine ? x.replace(/\s+/g, " ") : x.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n");
  return [...x.trim()].slice(0, max).join("").trim();
}

export type BookTexts = {
  message: string; // "Hello {shop}, I'd like to book a table for {people} on {date} at {time}."
  name: string; // "Name: {name}"
  note: string; // "Note: {note}"
  via: string; // "(via {link})"
};

const fillIn = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

/** The WhatsApp message, in the customer's language (texts + locale), Lebanon date and time. */
export function bookingMessage(
  texts: BookTexts,
  locale: string,
  b: { shop: string; people: number; at: number; name: string; note: string; link: string },
): string {
  const date = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Beirut" }).format(b.at);
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" }).format(b.at);
  const lines = [
    fillIn(texts.message, { shop: b.shop, people: clampPeople(b.people), date, time }),
    fillIn(texts.name, { name: cleanText(b.name, BOOK.nameMax) }),
  ];
  const note = cleanText(b.note, BOOK.noteMax, false);
  if (note) lines.push(fillIn(texts.note, { note }));
  lines.push(fillIn(texts.via, { link: b.link }));
  return lines.join("\n");
}

/** wa.me link to the shop's number (+961…), with an optional prepared message. */
export function waLink(number: string, text?: string): string {
  const to = number.replace(/\D/g, "");
  return text ? `https://wa.me/${to}?text=${encodeURIComponent(text)}` : `https://wa.me/${to}`;
}
