/**
 * Shop page filters (Settings → Filters): which ones the shop shows, in
 * which order. Stored in shops.filters: [{kind}, {kind: "option", name}].
 * Only filters that have data among the shop's items are shown.
 * Database check: private.filters_ok (same kinds, max 20, no duplicates).
 */
import type { StoreProduct } from "./types";
import { isAvailable, isOnSale, priceRange } from "./pricing";

export const FILTER_KINDS = ["category", "collection", "option", "brand", "price", "in_stock", "on_sale"] as const;
export type FilterKind = (typeof FILTER_KINDS)[number];
export type FilterDef = { kind: Exclude<FilterKind, "option"> } | { kind: "option"; name: string };
export const MAX_FILTERS = 20;

export const filterKey = (f: FilterDef) => (f.kind === "option" ? `option:${f.name.trim().toLowerCase()}` : f.kind);

/** Saved filters → clean list (unknown / broken / duplicate entries dropped). */
export function parseFilters(raw: unknown): FilterDef[] {
  if (!Array.isArray(raw)) return [];
  const out: FilterDef[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    let f: FilterDef | null = null;
    if (o.kind === "option" && typeof o.name === "string" && o.name.trim()) f = { kind: "option", name: o.name.trim().slice(0, 50) };
    else if (typeof o.kind === "string" && o.kind !== "option" && (FILTER_KINDS as readonly string[]).includes(o.kind)) f = { kind: o.kind as Exclude<FilterKind, "option"> };
    if (!f || seen.has(filterKey(f))) continue;
    seen.add(filterKey(f));
    out.push(f);
    if (out.length >= MAX_FILTERS) break;
  }
  return out;
}

/** Option type names used by the shop's items (case-insensitive, first spelling wins). */
export function optionNames(products: Pick<StoreProduct, "optionTypes">[]): string[] {
  const byKey = new Map<string, string>();
  for (const p of products) for (const t of p.optionTypes) {
    const k = t.name.trim().toLowerCase();
    if (k && !byKey.has(k)) byKey.set(k, t.name.trim());
  }
  return [...byKey.values()];
}

/** Every filter the owner could turn on for these items (Settings list). */
export function possibleFilters(products: Pick<StoreProduct, "optionTypes">[]): FilterDef[] {
  return [
    { kind: "category" },
    { kind: "collection" },
    ...optionNames(products).map((name) => ({ kind: "option" as const, name })),
    { kind: "brand" },
    { kind: "price" },
    { kind: "in_stock" },
    { kind: "on_sale" },
  ];
}

/** The choices one filter offers for these items ([] = no data → hidden). */
export function filterChoices(f: FilterDef, products: StoreProduct[]): string[] {
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.map((x) => x?.trim()).filter((x): x is string => !!x))];
  switch (f.kind) {
    case "category":
      return uniq(products.flatMap((p) => p.categories));
    case "collection":
      return uniq(products.map((p) => p.collection));
    case "brand":
      return uniq(products.map((p) => p.brand));
    case "option": {
      const key = f.name.trim().toLowerCase();
      return uniq(products.flatMap((p) => p.optionTypes.filter((t) => t.name.trim().toLowerCase() === key).flatMap((t) => t.values.map((v) => v.value))));
    }
    case "price":
      return PRICE_BANDS.filter((b) => products.some((p) => inBand(priceRange(p).min, b))).map((b) => b.id);
    case "in_stock":
      return products.some((p) => !isAvailable(p)) && products.some(isAvailable) ? ["yes"] : [];
    case "on_sale":
      return products.some(isOnSale) ? ["yes"] : [];
  }
}

/** Price bands for the Price filter (USD). */
export const PRICE_BANDS = [
  { id: "0-10", min: 0, max: 10 },
  { id: "10-25", min: 10, max: 25 },
  { id: "25-50", min: 25, max: 50 },
  { id: "50-100", min: 50, max: 100 },
  { id: "100+", min: 100, max: Infinity },
] as const;
export const inBand = (price: number, b: { min: number; max: number }) => price >= b.min && price < b.max;

/** Chosen value per filter key ("" = all). */
export type FilterState = Record<string, string>;

/** Does an item pass every chosen filter? */
export function passes(p: StoreProduct, filters: FilterDef[], state: FilterState): boolean {
  for (const f of filters) {
    const v = state[filterKey(f)];
    if (!v) continue;
    switch (f.kind) {
      case "category":
        if (!p.categories.includes(v)) return false;
        break;
      case "collection":
        if (p.collection !== v) return false;
        break;
      case "brand":
        if ((p.brand ?? "").trim() !== v) return false;
        break;
      case "option": {
        const key = f.name.trim().toLowerCase();
        const types = p.optionTypes.filter((t) => t.name.trim().toLowerCase() === key);
        if (!types.some((t) => t.values.some((x) => x.value.trim() === v))) return false;
        break;
      }
      case "price": {
        const band = PRICE_BANDS.find((b) => b.id === v);
        if (band && !inBand(priceRange(p).min, band)) return false;
        break;
      }
      case "in_stock":
        if (!isAvailable(p)) return false;
        break;
      case "on_sale":
        if (!isOnSale(p)) return false;
        break;
    }
  }
  return true;
}
