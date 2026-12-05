/**
 * Shop types — presets for the shop page filters now, and for the future
 * setup wizard (Step 21): each type suggests option types and filters.
 * Names of option types are SUGGESTIONS the owner can rename (product-
 * neutral: the platform never assumes "Size").
 * The list of ids must match the database check on shops.shop_type.
 */
import { t } from "../i18n";
import type { FilterDef } from "./filters";

export const SHOP_TYPE_IDS = [
  "fashion", "kids", "beauty", "perfume", "jewellery", "electronics", "supplements",
  "restaurant", "cafe", "sweets", "home_food", "gifts", "home", "toys", "other",
] as const;
export type ShopTypeId = (typeof SHOP_TYPE_IDS)[number];
export const isShopType = (x: unknown): x is ShopTypeId => typeof x === "string" && (SHOP_TYPE_IDS as readonly string[]).includes(x);

export type ShopTypeDef = {
  id: ShopTypeId;
  label: string;
  /** Suggested option types, e.g. ["Size", "Color"] (max 2 per item). */
  optionTypes: string[];
  /** Default shop page filters, in order. */
  filters: FilterDef[];
  /** Suggested theme for the wizard (Step 21). */
  theme: "atelier" | "glow" | "pulse" | "menu" | "bloom";
};

const L = () => t.shopTypes;
const opt = (name: string): FilterDef => ({ kind: "option", name });

export const SHOP_TYPES: Record<ShopTypeId, ShopTypeDef> = {
  fashion: { id: "fashion", label: L().fashion, optionTypes: ["Size", "Color"], theme: "atelier",
    filters: [{ kind: "category" }, { kind: "collection" }, opt("Size"), opt("Color"), { kind: "price" }, { kind: "on_sale" }] },
  kids: { id: "kids", label: L().kids, optionTypes: ["Age", "Color"], theme: "atelier",
    filters: [{ kind: "category" }, { kind: "collection" }, opt("Age"), opt("Color"), { kind: "price" }, { kind: "on_sale" }] },
  beauty: { id: "beauty", label: L().beauty, optionTypes: ["Shade", "Size"], theme: "glow",
    filters: [{ kind: "category" }, { kind: "brand" }, opt("Shade"), { kind: "price" }, { kind: "on_sale" }] },
  perfume: { id: "perfume", label: L().perfume, optionTypes: ["Size", "Concentration"], theme: "glow",
    filters: [{ kind: "category" }, { kind: "brand" }, opt("Size"), { kind: "price" }, { kind: "on_sale" }] },
  jewellery: { id: "jewellery", label: L().jewellery, optionTypes: ["Metal", "Size"], theme: "glow",
    filters: [{ kind: "category" }, { kind: "collection" }, opt("Metal"), { kind: "price" }, { kind: "on_sale" }] },
  electronics: { id: "electronics", label: L().electronics, optionTypes: ["Storage", "Color"], theme: "pulse",
    filters: [{ kind: "category" }, { kind: "brand" }, opt("Storage"), { kind: "price" }, { kind: "in_stock" }, { kind: "on_sale" }] },
  supplements: { id: "supplements", label: L().supplements, optionTypes: ["Flavor", "Weight"], theme: "pulse",
    filters: [{ kind: "category" }, { kind: "brand" }, opt("Flavor"), { kind: "price" }, { kind: "in_stock" }, { kind: "on_sale" }] },
  restaurant: { id: "restaurant", label: L().restaurant, optionTypes: ["Portion", "Extras"], theme: "menu",
    filters: [{ kind: "category" }, { kind: "price" }] },
  cafe: { id: "cafe", label: L().cafe, optionTypes: ["Size", "Milk"], theme: "menu",
    filters: [{ kind: "category" }, { kind: "price" }] },
  home_food: { id: "home_food", label: L().homeFood, optionTypes: ["Portion", "Tray size"], theme: "menu",
    filters: [{ kind: "category" }, { kind: "price" }] },
  sweets: { id: "sweets", label: L().sweets, optionTypes: ["Box size", "Flavor"], theme: "menu",
    filters: [{ kind: "category" }, opt("Flavor"), { kind: "price" }] },
  gifts: { id: "gifts", label: L().gifts, optionTypes: ["Size", "Color"], theme: "bloom",
    filters: [{ kind: "category" }, { kind: "collection" }, { kind: "price" }, { kind: "on_sale" }] },
  home: { id: "home", label: L().home, optionTypes: ["Size", "Color"], theme: "bloom",
    filters: [{ kind: "category" }, { kind: "collection" }, opt("Color"), { kind: "price" }, { kind: "on_sale" }] },
  toys: { id: "toys", label: L().toys, optionTypes: ["Age", "Color"], theme: "bloom",
    filters: [{ kind: "category" }, opt("Age"), { kind: "brand" }, { kind: "price" }, { kind: "on_sale" }] },
  other: { id: "other", label: L().other, optionTypes: [], theme: "atelier",
    filters: [{ kind: "category" }, { kind: "collection" }] },
};

export const SHOP_TYPE_LIST: ShopTypeDef[] = SHOP_TYPE_IDS.map((id) => SHOP_TYPES[id]);

/**
 * Default filters for a shop: the type's preset, plus the shop's OWN
 * option types ("Other" = Category + Collection + its option types).
 */
export function defaultFilters(type: ShopTypeId, ownOptionNames: string[]): FilterDef[] {
  const base = SHOP_TYPES[type].filters;
  const seen = new Set(base.map((f) => (f.kind === "option" ? `option:${f.name.toLowerCase()}` : f.kind)));
  const extra = ownOptionNames.filter((n) => !seen.has(`option:${n.trim().toLowerCase()}`)).map((n) => opt(n.trim()));
  return [...base, ...extra].slice(0, 20);
}
