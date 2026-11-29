/**
 * Dates/times in Lebanon (Asia/Beirut), the same on the server and in the
 * browser (so pages never show a different time while loading).
 * Used for the sale end date: the form shows Beirut time, the database
 * stores an exact moment (ISO).
 */
const TZ = "Asia/Beirut";

/** Offset of Beirut from UTC (in minutes) at a moment. */
function beirutOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** ISO moment → "YYYY-MM-DDTHH:mm" in Beirut (for <input type="datetime-local">). */
export function isoToBeirutInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const local = new Date(d.getTime() + beirutOffsetMinutes(d) * 60000);
  return local.toISOString().slice(0, 16);
}

/** "YYYY-MM-DDTHH:mm" typed in Beirut time → ISO moment (or null). */
export function beirutInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const asUtc = new Date(`${value}:00Z`);
  // Two passes handle the day the clocks change.
  let guess = new Date(asUtc.getTime() - beirutOffsetMinutes(asUtc) * 60000);
  guess = new Date(asUtc.getTime() - beirutOffsetMinutes(guess) * 60000);
  return guess.toISOString();
}
