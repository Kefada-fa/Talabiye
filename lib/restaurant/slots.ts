/**
 * "Order for later" time slots at checkout (Restaurant mode). The SAME rule
 * as the database (private.order_slots, migration 20261207100000):
 * every `minutes` from the start of each open range (the last slot starts
 * before closing), not before now + prep (+ busy), up to today + `days`
 * (Lebanon). place_order checks the chosen slot again, and whether it is full.
 * Pure functions (unit-tested with the same cases).
 */
import { fill, t } from "../i18n";
import { hourRanges, isOpenAt, type Hours } from "../storefront/hours";
import { busyNow, type RestaurantSettings } from "./settings";

const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** "2026-12-07" (Lebanon) of a moment. */
export const beirutDay = (ms: number) => dayKeyFmt.format(ms);
/** "18:30" (Lebanon) of a moment. */
export const beirutTime = (ms: number) => timeFmt.format(ms);

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Every slot start (ms), sorted. */
export function orderSlots(hours: Hours | null, minutes: number, earliest: number, days: number, now: number): number[] {
  const last = addDays(beirutDay(now), days);
  const step = minutes * 60_000;
  const out = new Set<number>();
  for (const r of hourRanges(hours, now, -1, days + 2)) {
    for (let s = r.starts; s <= r.ends - 60_000; s += step) {
      if (s >= earliest && beirutDay(s) <= last) out.add(s);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** Minutes ahead the first slot must be: prep "from" (15 when not set) + busy. */
export const slotLead = (s: Pick<RestaurantSettings, "prepMin" | "busyMinutes" | "busyUntil">, now: number) => (s.prepMin ?? 15) + busyNow(s, now);

export type SlotDay = { day: string; label: string; times: { value: string; label: string; full: boolean }[] };

/** The checkout's slot grid: days → times ("Today", "Tomorrow", "Wed 9 Dec"). Full slots stay, marked full. */
export function slotGrid(
  hours: Hours | null,
  s: Pick<RestaurantSettings, "slotMinutes" | "prepMin" | "busyMinutes" | "busyUntil">,
  daysAhead: number,
  full: { day: string; slot: string }[],
  now: number,
): SlotDay[] {
  const fullSet = new Set(full.map((f) => `${f.day} ${f.slot}`));
  const today = beirutDay(now);
  const dayLabel = new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const clock = new Intl.DateTimeFormat(t.locale, { hour: "numeric", minute: "2-digit", timeZone: "Asia/Beirut" });
  const out: SlotDay[] = [];
  for (const ms of orderSlots(hours, s.slotMinutes, now + slotLead(s, now) * 60_000, daysAhead, now)) {
    const day = beirutDay(ms);
    let g = out.at(-1);
    if (!g || g.day !== day) {
      const label = day === today ? t.checkout.today : day === addDays(today, 1) ? t.checkout.tomorrow : dayLabel.format(new Date(`${day}T12:00:00Z`));
      g = { day, label, times: [] };
      out.push(g);
    }
    const value = beirutTime(ms);
    g.times.push({ value, label: clock.format(ms), full: fullSet.has(`${day} ${value}`) });
  }
  return out;
}

/**
 * When can this shop take an order right now?
 *   asap  = "As soon as possible" allowed (open, or hours aren't enforced)
 *   later = time slots allowed
 *   closedText = why nothing can be ordered (closed, no later)
 */
export function orderTiming(
  hours: Hours | null,
  s: Pick<RestaurantSettings, "restaurantOn" | "hoursOrderingOn" | "closedMode" | "laterOn">,
  now: number,
): { asap: boolean; later: boolean; timing: boolean } {
  const rule = s.restaurantOn && s.hoursOrderingOn && !!hours;
  const open = rule ? isOpenAt(hours, now) ?? true : true;
  const later = s.restaurantOn && !!hours && (s.laterOn || (rule && s.closedMode === "later")) && (open || s.closedMode === "later");
  return { asap: open, later, timing: s.restaurantOn && (s.laterOn || rule) };
}

/** Prep time now: the shop's min–max + busy minutes (null = not set). */
export type PrepRange = { min: number; max: number };

export function prepRange(s: Pick<RestaurantSettings, "prepMin" | "prepMax" | "busyMinutes" | "busyUntil">, now: number): PrepRange | null {
  if (s.prepMin === null || s.prepMax === null) return null;
  const b = busyNow(s, now);
  return { min: s.prepMin + b, max: s.prepMax + b };
}

/**
 * THE wait-time text, everywhere (menu card, checkout, pickup card):
 * prep (+ busy, from prepRange) + the chosen area's extra minutes for
 * delivery. Delivery → "Arrives in about 25–35 min"; pickup / dine-in →
 * "Ready in 15–25 min". Null when the shop set no prep time.
 */
export function etaText(prep: PrepRange | null, method: "delivery" | "pickup" | "dine_in", areaMinutes = 0): string | null {
  if (!prep) return null;
  const add = method === "delivery" ? Math.max(0, areaMinutes) : 0;
  return fill(method === "delivery" ? t.dish.arrives : t.dish.prep, { min: prep.min + add, max: prep.max + add });
}
