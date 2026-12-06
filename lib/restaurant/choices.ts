/**
 * What a customer picks on a restaurant item: add-on options, "leave out"
 * removals, a kitchen note, and for a meal deal one item per step.
 * Pure functions (no database, no browser) shared by the item page, the
 * dish sheet, the cart and the fresh-cart check. Prices here are for
 * DISPLAY: place_order re-checks everything (Part C).
 */
import type { Localized } from "../i18n/owner-text";
import type { RestaurantSettings } from "./settings";
import { KITCHEN_NOTE_MAX, soldOutNow } from "./menu";

// ------------------------------------------------------------------ shapes
export type StoreAddonOption = { id: string; name: Localized; price: number; soldOutUntil: string | null };
export type StoreAddonGroup = { id: string; name: Localized; required: boolean; min: number; max: number; options: StoreAddonOption[] };
export type StoreDealStep = { id: string; name: Localized; items: { productId: string; upgrade: number }[] };

/** The shop's restaurant data for its public pages. */
export type StoreMenu = {
  settings: RestaurantSettings;
  groups: Record<string, StoreAddonGroup>;
  itemGroups: Record<string, string[]>; // product → its groups, in order
  deals: Record<string, StoreDealStep[]>; // deal product → its steps, in order
  categories: string[]; // the shop's categories, in the owner's order
  categoryPhotos?: Record<string, { url: string; focus: import("@/components/photo/focused-photo").PhotoFocus }>; // name → cover
};

export type AddonPick = { groupId: string; optionId: string };
export type DealPick = { stepId: string; productId: string };
export type LineChoices = { addons: AddonPick[]; removals: string[]; note: string; deal: DealPick[] };

export const NO_CHOICES: LineChoices = { addons: [], removals: [], note: "", deal: [] };

export const hasChoices = (c: LineChoices | null | undefined): c is LineChoices =>
  !!c && (c.addons.length > 0 || c.removals.length > 0 || c.note.trim() !== "" || c.deal.length > 0);

/**
 * The cart line's identity: the same burger with and without onions is two
 * lines. Picks are sorted so the order of tapping doesn't matter.
 */
export function lineKey(productId: string, variantId: string | null, c: LineChoices | null | undefined): string {
  if (!hasChoices(c)) return `${productId}:${variantId ?? ""}`;
  const addons = c.addons.map((a) => `${a.groupId}=${a.optionId}`).sort().join(",");
  const removals = [...c.removals].sort().join(",");
  const deal = c.deal.map((d) => `${d.stepId}=${d.productId}`).sort().join(",");
  return `${productId}:${variantId ?? ""}|${addons}|${removals}|${c.note.trim()}|${deal}`;
}

// ------------------------------------------------------------- add-ons
/** The add-on groups an item shows (only when the shop has add-ons on). */
export function groupsFor(productId: string, menu: StoreMenu | null): StoreAddonGroup[] {
  if (!menu || !menu.settings.addonsOn) return [];
  return (menu.itemGroups[productId] ?? []).map((id) => menu.groups[id]).filter((g): g is StoreAddonGroup => !!g && g.options.length > 0);
}

/** Lowest number of choices a group needs (a required group needs at least 1). */
export const groupMin = (g: Pick<StoreAddonGroup, "required" | "min">) => (g.required ? Math.max(1, g.min) : 0);

/** What the chosen add-ons add to one item. */
export function addonsTotal(groups: StoreAddonGroup[], picks: AddonPick[]): number {
  let cents = 0;
  for (const p of picks) {
    const o = groups.find((g) => g.id === p.groupId)?.options.find((x) => x.id === p.optionId);
    if (o) cents += Math.round(o.price * 100);
  }
  return cents / 100;
}

export type ChoiceProblem =
  | { kind: "required"; groupId: string }
  | { kind: "min"; groupId: string; min: number }
  | { kind: "max"; groupId: string; max: number }
  | { kind: "soldOut"; groupId: string; optionId: string }
  | { kind: "unknown" }
  | { kind: "note" };

/** Everything wrong with the picks (empty list = can be added). */
export function choiceProblems(groups: StoreAddonGroup[], c: LineChoices, now: number): ChoiceProblem[] {
  const out: ChoiceProblem[] = [];
  for (const p of c.addons) {
    const g = groups.find((x) => x.id === p.groupId);
    const o = g?.options.find((x) => x.id === p.optionId);
    if (!g || !o) out.push({ kind: "unknown" });
    else if (soldOutNow(o.soldOutUntil, now)) out.push({ kind: "soldOut", groupId: g.id, optionId: o.id });
  }
  for (const g of groups) {
    const n = new Set(c.addons.filter((a) => a.groupId === g.id).map((a) => a.optionId)).size;
    const min = groupMin(g);
    if (n === 0 && g.required) out.push({ kind: "required", groupId: g.id });
    else if (n < min) out.push({ kind: "min", groupId: g.id, min });
    if (n > g.max) out.push({ kind: "max", groupId: g.id, max: g.max });
  }
  if (c.note.length > KITCHEN_NOTE_MAX) out.push({ kind: "note" });
  return out;
}

/**
 * Tapping an option: a one-choice group swaps the pick; otherwise it is
 * added / removed, never past the group's max (sold-out options can't be picked).
 */
export function toggleAddon(group: StoreAddonGroup, picks: AddonPick[], optionId: string, now: number): AddonPick[] {
  const mine = picks.filter((p) => p.groupId === group.id);
  const others = picks.filter((p) => p.groupId !== group.id);
  if (mine.some((p) => p.optionId === optionId)) return [...others, ...mine.filter((p) => p.optionId !== optionId)];
  const o = group.options.find((x) => x.id === optionId);
  if (!o || soldOutNow(o.soldOutUntil, now)) return picks;
  if (group.max === 1) return [...others, { groupId: group.id, optionId }];
  if (mine.length >= group.max) return picks;
  return [...others, ...mine, { groupId: group.id, optionId }];
}

// ------------------------------------------------------------ meal deals
/** What the deal's upgrades add to the meal price. */
export function dealTotal(steps: StoreDealStep[], picks: DealPick[]): number {
  let cents = 0;
  for (const p of picks) {
    const it = steps.find((s) => s.id === p.stepId)?.items.find((i) => i.productId === p.productId);
    if (it) cents += Math.round(it.upgrade * 100);
  }
  return cents / 100;
}

/** Steps still without a (pickable) choice, in order. */
export function missingDealSteps(steps: StoreDealStep[], picks: DealPick[], canPick: (productId: string) => boolean): StoreDealStep[] {
  return steps.filter((s) => {
    const p = picks.find((x) => x.stepId === s.id);
    return !p || !s.items.some((i) => i.productId === p.productId) || !canPick(p.productId);
  });
}

/** Picks one item for a step (replacing that step's earlier pick). */
export const pickDeal = (picks: DealPick[], stepId: string, productId: string): DealPick[] => [...picks.filter((p) => p.stepId !== stepId), { stepId, productId }];

// ------------------------------------------------------------- the line
/** One unit's price: the item's own price + add-ons + deal upgrades. */
export function choicesTotal(groups: StoreAddonGroup[], steps: StoreDealStep[], c: LineChoices | null | undefined): number {
  if (!c) return 0;
  return (Math.round(addonsTotal(groups, c.addons) * 100) + Math.round(dealTotal(steps, c.deal) * 100)) / 100;
}

/** A clean copy of picks coming from the browser (shapes + sizes only). */
export function readChoices(raw: unknown): LineChoices | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const ID = /^[0-9a-f-]{36}$/i;
  const list = (x: unknown) => (Array.isArray(x) ? x.slice(0, 40) : []);
  const addons = list(r.addons)
    .filter((a): a is AddonPick => !!a && typeof a === "object" && ID.test(String((a as AddonPick).groupId)) && ID.test(String((a as AddonPick).optionId)))
    .map((a) => ({ groupId: String(a.groupId), optionId: String(a.optionId) }));
  const deal = list(r.deal)
    .filter((d): d is DealPick => !!d && typeof d === "object" && ID.test(String((d as DealPick).stepId)) && ID.test(String((d as DealPick).productId)))
    .map((d) => ({ stepId: String(d.stepId), productId: String(d.productId) }));
  const removals = list(r.removals).filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 40)).slice(0, 12);
  const note = typeof r.note === "string" ? r.note.slice(0, KITCHEN_NOTE_MAX) : "";
  const c = { addons, removals, note, deal };
  return hasChoices(c) ? c : null;
}
