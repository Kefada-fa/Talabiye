/**
 * Working hours (Settings → Shop info), shown on the Contact page with an
 * "Open now / Closed" chip worked out in LEBANON time (Asia/Beirut).
 * Restaurant mode (Step 10b) reuses it.
 *   { mon: { open: true, from: "09:00", to: "18:00" }, sun: { open: false }, … }
 * A day left out = not given. "to" earlier than "from" = closes after midnight.
 */
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
export type DayHours = { open: boolean; from?: string; to?: string };
export type Hours = Partial<Record<Day, DayHours>>;

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** Reads saved hours; anything broken is dropped. */
export function parseHours(raw: unknown): Hours | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Hours = {};
  for (const d of DAYS) {
    const v = (raw as Record<string, unknown>)[d];
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (o.open === false) out[d] = { open: false };
    else if (o.open === true && typeof o.from === "string" && typeof o.to === "string" && TIME.test(o.from) && TIME.test(o.to) && o.from !== o.to)
      out[d] = { open: true, from: o.from, to: o.to };
  }
  return Object.keys(out).length ? out : null;
}

/** Problems with hours typed in the form (empty = fine). Keys = day. */
export function hoursProblems(h: Hours): Partial<Record<Day, "time" | "same">> {
  const out: Partial<Record<Day, "time" | "same">> = {};
  for (const d of DAYS) {
    const v = h[d];
    if (!v?.open) continue;
    if (!v.from || !v.to || !TIME.test(v.from) || !TIME.test(v.to)) out[d] = "time";
    else if (v.from === v.to) out[d] = "same";
  }
  return out;
}

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Day + minutes since midnight in Lebanon for a moment in time. */
export function beirutClock(now: number): { day: Day; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = get("weekday").toLowerCase().slice(0, 3) as Day;
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/**
 * Open right now (Lebanon time)? null = we can't tell (today not given).
 * Hours past midnight count for the day they started.
 */
export function isOpenNow(hours: Hours | null, now: number): boolean | null {
  if (!hours) return null;
  const { day, minutes } = beirutClock(now);
  const i = DAYS.indexOf(day);
  const yesterday = hours[DAYS[(i + 6) % 7]];
  // Still open from yesterday's late shift (e.g. Fri 18:00 → 02:00)?
  if (yesterday?.open && yesterday.from && yesterday.to && mins(yesterday.to) < mins(yesterday.from) && minutes < mins(yesterday.to)) return true;
  const today = hours[day];
  if (!today) return null; // today not given: we can't tell
  if (!today.open || !today.from || !today.to) return false;
  const from = mins(today.from);
  const to = mins(today.to);
  return to > from ? minutes >= from && minutes < to : minutes >= from; // late shift: open from "from" to midnight today
}
