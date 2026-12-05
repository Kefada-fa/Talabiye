/**
 * Restaurant menu rules shared by the back office, the shop page and the
 * checkout: dish badges, "sold out today", available hours, add-on groups,
 * meal deals, "Goes well with" lists. The database enforces the same
 * limits (migration 20261206100000); place_order re-checks orders (part C).
 */
import { beirutClock } from "../storefront/hours";
import type { Localized } from "../i18n/owner-text";

// ------------------------------------------------------------------ badges
/** Badges stored on the item. Spicy is its own level (0–3); New and
 *  Bestseller use the existing automatic rules. */
export const DISH_BADGES = ["vegetarian", "vegan", "gluten_free", "halal", "nuts", "sesame", "chefs_pick", "limited"] as const;
export type DishBadge = (typeof DISH_BADGES)[number];
export const isDishBadge = (x: unknown): x is DishBadge => typeof x === "string" && (DISH_BADGES as readonly string[]).includes(x);
/** Badges that customers can filter by (only those the shop really uses show). */
export const DIETARY_BADGES = ["vegetarian", "vegan", "gluten_free", "halal"] as const satisfies readonly DishBadge[];

/** Dietary filter chips for a shop: only badges some visible item uses, in a fixed order. */
export function dietaryFilters(items: { dishBadges: string[] }[]): DishBadge[] {
  const used = new Set(items.flatMap((i) => i.dishBadges));
  return DIETARY_BADGES.filter((b) => used.has(b));
}

export const SPICY_MAX = 3;
export const CALORIES_MAX = 10000;
export const SERVES_MAX = 50;
export const LEAVE_OUT_MAX = 12;
export const LEAVE_OUT_LEN = 40;
export const KITCHEN_NOTE_MAX = 140;
export const GOES_WITH_MAX = 6;
export const ITEM_ADDON_GROUPS_MAX = 10;

// --------------------------------------------------------- sold out today
/** Sold out right now? ("sold out today" ends by itself at the next opening.) */
export const soldOutNow = (until: string | null | undefined, now: number) => !!until && Date.parse(until) > now;

// --------------------------------------------------------- available hours
export type AvailHours = { from: string; to: string; mode: "hide" | "show" } | null;

/** Can the item be ordered at this moment (Lebanon time)? An end not after
 *  the start = past midnight (e.g. 22:00–02:00). */
export function availableAt(h: AvailHours, now: number): boolean {
  if (!h) return true;
  const { minutes } = beirutClock(now);
  const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const a = m(h.from);
  const b = m(h.to);
  return b > a ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

/** "hide" items disappear outside their hours; "show" ones say "Available from 7:00". */
export function availabilityView(h: AvailHours, now: number): "ok" | "hidden" | "later" {
  if (availableAt(h, now)) return "ok";
  return h?.mode === "show" ? "later" : "hidden";
}

/** "07:00" → "7:00" (shown to customers). */
export const shortTime = (hhmm: string) => hhmm.replace(/^0(\d)/, "$1");

/**
 * When an item outside its hours can be ordered: "today" (its window is
 * still to come today → "Available 7:00–11:00") or "tomorrow" (today's
 * window has passed → "Tomorrow from 7:00"). Lebanon time.
 */
export function availWhen(h: NonNullable<AvailHours>, now: number): { when: "today" | "tomorrow"; from: string; to: string } {
  const { minutes } = beirutClock(now);
  const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const passed = m(h.to) > m(h.from) && minutes >= m(h.to);
  return { when: passed ? "tomorrow" : "today", from: shortTime(h.from), to: shortTime(h.to) };
}

// ------------------------------------------------- "Goes well with" lists
export type LinkCandidate = { id: string; isActive: boolean; soldOutUntil: string | null; kind?: string };

/** The items of a saved list that can be shown right now: not deleted, not
 *  hidden, not sold out (in the saved order, no repeats, max `max`). */
export function liveLinks<T extends LinkCandidate>(ids: string[], items: T[], now: number, max = GOES_WITH_MAX): T[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: T[] = [];
  for (const id of new Set(ids)) {
    const it = byId.get(id);
    if (it && it.isActive && !soldOutNow(it.soldOutUntil, now)) out.push(it);
    if (out.length >= max) break;
  }
  return out;
}

// --------------------------------------------------------- add-on groups
export const ADDON_NAME_LEN = 40;
export const ADDON_OPTIONS_MAX = 30;
export const ADDON_GROUPS_MAX = 50;
export const ADDON_PRICE_MAX = 10000;

export type AddonOptionForm = { id: string | null; name: string; price: string; cost?: string };
export type AddonGroupForm = { id: string | null; name: string; required: boolean; min: number; max: number; options: AddonOptionForm[] };

export type AddonProblem = "name" | "options" | "optionName" | "price" | "cost" | "max" | "html";

const HTML = /<\s*\/?\s*[A-Za-z!]/;
const money = (s: string) => /^\d{1,5}(\.\d{1,2})?$/.test(s.trim()) && Number(s) <= ADDON_PRICE_MAX;

/** Problems with an add-on group form (same rules as save_addon_group). */
export function addonGroupProblems(g: AddonGroupForm): AddonProblem[] {
  const p = new Set<AddonProblem>();
  const name = g.name.trim();
  if (!name || name.length > ADDON_NAME_LEN) p.add("name");
  if (HTML.test(g.name)) p.add("html");
  if (g.options.length < 1 || g.options.length > ADDON_OPTIONS_MAX) p.add("options");
  for (const o of g.options) {
    if (!o.name.trim() || o.name.trim().length > ADDON_NAME_LEN) p.add("optionName");
    if (HTML.test(o.name)) p.add("html");
    if (!money(o.price)) p.add("price");
    if (o.cost !== undefined && o.cost.trim() !== "" && !money(o.cost)) p.add("cost");
  }
  const min = g.required ? Math.max(1, g.min) : 0;
  if (!Number.isInteger(g.max) || g.max < Math.max(min, 1) || g.max > Math.max(g.options.length, 1)) p.add("max");
  return [...p];
}

/** The group as save_addon_group data (English edited; other languages kept). */
export function addonGroupPayload(g: AddonGroupForm, names: Map<string, Localized>, withCosts: boolean) {
  const keep = (id: string | null, en: string): Localized => ({ ...(id ? names.get(id) : undefined), en: en.trim() });
  return {
    id: g.id,
    name: keep(g.id, g.name),
    required: g.required,
    min: g.required ? Math.max(1, g.min) : 0,
    max: g.max,
    options: g.options.map((o) => ({
      id: o.id,
      name: keep(o.id, o.name),
      price: Number(o.price),
      ...(withCosts ? { cost: o.cost === undefined || o.cost.trim() === "" ? null : Number(o.cost) } : {}),
    })),
  };
}

/** "Choose 1", "Choose up to 3", "Choose 2 to 4" — how a group reads. */
export function choiceRule(g: { required: boolean; min: number; max: number }): { kind: "exactly" | "upTo" | "range"; min: number; max: number } {
  const min = g.required ? Math.max(1, g.min) : 0;
  if (min > 0 && min === g.max) return { kind: "exactly", min, max: g.max };
  if (min <= 1) return { kind: "upTo", min, max: g.max };
  return { kind: "range", min, max: g.max };
}

// ------------------------------------------------------------- meal deals
export const DEAL_STEPS_MIN = 2;
export const DEAL_STEPS_MAX = 4;
export const DEAL_STEP_ITEMS_MAX = 30;

export type DealStepForm = { name: string; items: { productId: string; upgrade: string; cost?: string }[] };
export type DealProblem = "steps" | "stepName" | "items" | "upgrade" | "cost" | "html" | "repeat";

/** Problems with meal deal steps (same rules as save_deal). */
export function dealProblems(steps: DealStepForm[]): DealProblem[] {
  const p = new Set<DealProblem>();
  if (steps.length < DEAL_STEPS_MIN || steps.length > DEAL_STEPS_MAX) p.add("steps");
  for (const s of steps) {
    if (!s.name.trim() || s.name.trim().length > ADDON_NAME_LEN) p.add("stepName");
    if (HTML.test(s.name)) p.add("html");
    if (s.items.length < 1 || s.items.length > DEAL_STEP_ITEMS_MAX) p.add("items");
    if (new Set(s.items.map((i) => i.productId)).size !== s.items.length) p.add("repeat");
    for (const i of s.items) {
      if (!money(i.upgrade)) p.add("upgrade");
      if (i.cost !== undefined && i.cost.trim() !== "" && !money(i.cost)) p.add("cost");
    }
  }
  return [...p];
}

/** A deal is shown to customers only when it is complete (2–4 steps, each with an item that can be picked). */
export function dealReady(steps: { items: { soldOut: boolean; isActive: boolean }[] }[]): boolean {
  return steps.length >= DEAL_STEPS_MIN && steps.length <= DEAL_STEPS_MAX && steps.every((s) => s.items.some((i) => i.isActive && !i.soldOut));
}
