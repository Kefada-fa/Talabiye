/**
 * Delivery / pickup day choices at checkout, in Lebanon time:
 * "Today" (only before the shop's hour), "Tomorrow", then the next dates
 * up to the shop's limit. place_order checks the same rules again.
 */
import { t } from "@/lib/i18n";

export type DayChoice = { value: string; label: string }; // value = YYYY-MM-DD

function beirutParts(now: Date): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Beirut",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function dayChoices(opts: { maxAhead: number; todayUntil: number | null; now?: Date }): DayChoice[] {
  const { date: today, hour } = beirutParts(opts.now ?? new Date());
  const fmt = new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const out: DayChoice[] = [];
  if (opts.todayUntil !== null && hour < opts.todayUntil) out.push({ value: today, label: t.checkout.today });
  for (let i = 1; i <= opts.maxAhead; i++) {
    const value = addDays(today, i);
    out.push({ value, label: i === 1 ? t.checkout.tomorrow : fmt.format(new Date(`${value}T12:00:00Z`)) });
  }
  return out;
}

/** "Sat, Dec 6" for a YYYY-MM-DD date (receipts, messages). */
export function formatDay(value: string): string {
  return new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${value}T12:00:00Z`),
  );
}
