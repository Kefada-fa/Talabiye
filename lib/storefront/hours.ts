/**
 * Working hours (Settings → Shop info), shown on the Contact page with an
 * "Open now / Closed" chip worked out in LEBANON time (Asia/Beirut).
 * Restaurant mode (Step 10b) uses them for ordering too.
 *   { mon: { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "01:00" }, sun: { open: false }, … }
 * A day left out = not given. An end not after its start = closes after
 * midnight. Up to 2 ranges a day: range 1 then ends the same day, range 2
 * starts after it (and may close after midnight).
 * The SAME rules live in the database (private.hours_ok, hour_ranges,
 * next_opening, is_open_at, open_until) — keep both in step (tested).
 */
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
export type DayHours = { open: boolean; from?: string; to?: string; from2?: string; to2?: string };
export type Hours = Partial<Record<Day, DayHours>>;

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const isTime = (x: unknown): x is string => typeof x === "string" && TIME.test(x);

/** Reads saved hours; anything broken is dropped. */
export function parseHours(raw: unknown): Hours | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Hours = {};
  for (const d of DAYS) {
    const v = (raw as Record<string, unknown>)[d];
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (o.open === false) out[d] = { open: false };
    else if (o.open === true && isTime(o.from) && isTime(o.to) && o.from !== o.to) {
      const day: DayHours = { open: true, from: o.from, to: o.to };
      if (isTime(o.from2) && isTime(o.to2) && !secondRangeProblem(day.from!, day.to!, o.from2, o.to2)) {
        day.from2 = o.from2;
        day.to2 = o.to2;
      }
      out[d] = day;
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Why a 2nd range doesn't fit after the 1st (null = fine). */
function secondRangeProblem(from: string, to: string, from2: string, to2: string): "same" | "order" | null {
  if (from2 === to2) return "same";
  if (to <= from || from2 < to) return "order"; // range 1 ends the same day; range 2 starts after it
  return null;
}

export type HoursProblem = "time" | "same" | "order";

/** Problems with hours typed in the form (empty = fine). Keys = day. */
export function hoursProblems(h: Hours): Partial<Record<Day, HoursProblem>> {
  const out: Partial<Record<Day, HoursProblem>> = {};
  for (const d of DAYS) {
    const v = h[d];
    if (!v?.open) continue;
    if (!isTime(v.from) || !isTime(v.to)) out[d] = "time";
    else if (v.from === v.to) out[d] = "same";
    else if (v.from2 !== undefined || v.to2 !== undefined) {
      if (!isTime(v.from2) || !isTime(v.to2)) out[d] = "time";
      else {
        const p = secondRangeProblem(v.from, v.to, v.from2, v.to2);
        if (p) out[d] = p;
      }
    }
  }
  return out;
}

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// --------------------------------------------------------------- Lebanon clock
const PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Beirut",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function beirutParts(ms: number) {
  const p = PARTS.formatToParts(new Date(ms));
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return {
    y: Number(get("year")),
    m: Number(get("month")),
    d: Number(get("day")),
    day: get("weekday").toLowerCase().slice(0, 3) as Day,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
    s: Number(get("second")),
  };
}

/** Day + minutes since midnight in Lebanon for a moment in time. */
export function beirutClock(now: number): { day: Day; minutes: number } {
  const { day, minutes } = beirutParts(now);
  return { day, minutes };
}

/** Lebanon's offset from UTC (ms) at a moment. */
function offsetAt(ms: number): number {
  const p = beirutParts(ms);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, 0, p.minutes, p.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** A Lebanon wall-clock time (date + minutes, may pass 1440) as a moment.
 *  A time skipped by the spring change counts with the offset before it
 *  (like the database). */
export function beirutMoment(y: number, m: number, d: number, minutes: number): number {
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}

/** Calendar date in Lebanon, moved by `add` days. */
function beirutDate(ms: number, add = 0): { y: number; m: number; d: number; day: Day } {
  const p = beirutParts(ms);
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + add));
  const dow = (t.getUTCDay() + 6) % 7; // 0 = Monday
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), day: DAYS[dow] };
}

export type Range = { starts: number; ends: number };

/** Every open range of the Lebanon days (today + `from` … today + `from` + `count` − 1), as moments. */
export function hourRanges(hours: Hours | null, now: number, from: number, count: number): Range[] {
  if (!hours) return [];
  const out: Range[] = [];
  for (let i = from; i < from + count; i++) {
    const date = beirutDate(now, i);
    const v = hours[date.day];
    if (!v?.open) continue;
    for (const [f, t] of [[v.from, v.to], [v.from2, v.to2]] as const) {
      if (!f || !t) continue;
      const a = mins(f);
      const b = mins(t) <= a ? mins(t) + 1440 : mins(t);
      out.push({ starts: beirutMoment(date.y, date.m, date.d, a), ends: beirutMoment(date.y, date.m, date.d, b) });
    }
  }
  return out.sort((x, y) => x.starts - y.starts);
}

/** Noon of the Lebanon day today + `add` (a safe moment to name that day). */
export function beirutNoon(now: number, add = 0): number {
  const t = beirutDate(now, add);
  return beirutMoment(t.y, t.m, t.d, 12 * 60);
}

/** The next midnight in Lebanon after a moment. */
export function nextBeirutMidnight(now: number): number {
  const t = beirutDate(now, 1);
  return beirutMoment(t.y, t.m, t.d, 0);
}

/**
 * When the shop next OPENS after `now` ("sold out today" comes back then).
 * No hours, or no open day in the next week → the next midnight in Lebanon.
 */
export function nextOpening(hours: Hours | null, now: number): number {
  const next = hourRanges(hours, now, -1, 10).find((r) => r.starts > now);
  return next ? next.starts : nextBeirutMidnight(now);
}

/** The range open at `now`, if any. */
function currentRange(hours: Hours | null, now: number): Range | null {
  const hits = hourRanges(hours, now, -1, 2).filter((r) => r.starts <= now && now < r.ends);
  return hits.length ? hits.reduce((a, b) => (b.ends > a.ends ? b : a)) : null;
}

/** Open at a moment? null = we can't tell (no hours given). */
export function isOpenAt(hours: Hours | null, now: number): boolean | null {
  if (!hours) return null;
  return currentRange(hours, now) !== null;
}

/** When the current open range ends ("busy" switches off then); closed or
 *  no hours → the next midnight in Lebanon. */
export function openUntil(hours: Hours | null, now: number): number {
  return currentRange(hours, now)?.ends ?? nextBeirutMidnight(now);
}

/**
 * Open right now (Lebanon time)? null = we can't tell (today not given) —
 * the Contact page's chip. Hours past midnight count for the day they started.
 */
export function isOpenNow(hours: Hours | null, now: number): boolean | null {
  if (!hours) return null;
  if (currentRange(hours, now)) return true;
  return hours[beirutClock(now).day] ? false : null; // today not given: we can't tell
}

/** "09:00–15:00, 18:00–01:00" for a day. */
export function dayText(h: DayHours): string {
  const one = `${h.from}–${h.to}`;
  return h.from2 && h.to2 ? `${one}, ${h.from2}–${h.to2}` : one;
}
