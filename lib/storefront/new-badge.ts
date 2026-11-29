/**
 * The "New" badge on items:
 *   auto = New for 20 days after the item was created, then off by itself;
 *   on / off = the owner's choice (always wins).
 * Worked out when the page is drawn (no background job needed).
 */
export type NewMode = "auto" | "on" | "off";
export const NEW_DAYS = 20;
const DAY = 24 * 60 * 60 * 1000;

export const isNewMode = (x: unknown): x is NewMode => x === "auto" || x === "on" || x === "off";

/** When the automatic badge ends (created + 20 days). */
export function newUntil(createdAt: string): Date {
  return new Date(Date.parse(createdAt) + NEW_DAYS * DAY);
}

/** Does the item show the New badge right now? */
export function isNew(mode: NewMode, createdAt: string, now: number): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;
  const created = Date.parse(createdAt);
  return Number.isFinite(created) && now < created + NEW_DAYS * DAY;
}
