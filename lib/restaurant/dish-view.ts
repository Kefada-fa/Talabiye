/**
 * Builds what the item page / dish sheet / cart need about restaurant
 * dishes from the public data: state, add-on groups, meal deal steps with
 * the step items' names + photos, and "Goes well with" suggestions.
 */
import { listPrice, maxQuantity, unitPrice } from "../storefront/pricing";
import type { StoreProduct } from "../storefront/types";
import { productText, type Reader } from "../storefront/view";
import { groupsFor, type StoreMenu } from "./choices";
import { canPickInDeal, dishState } from "./dish";
import { GOES_WITH_MAX } from "./menu";
import type { DealItemInfo } from "@/components/storefront/dish-choices";
import type { GoesWithItem } from "@/components/storefront/goes-with";
import type { DishData } from "@/components/storefront/product-view";

/** Suggestions that can be shown now (not hidden / sold out), in the saved order. */
export function suggestionItems(ids: string[], all: StoreProduct[], menu: StoreMenu | null, reader: Reader, now: number, maxPieces: number, max = GOES_WITH_MAX): GoesWithItem[] {
  const byId = new Map(all.map((p) => [p.id, p]));
  const out: GoesWithItem[] = [];
  for (const id of new Set(ids)) {
    const p = byId.get(id);
    if (!p || p.kind !== "item" || dishState(p, menu, all, now) !== "ok") continue;
    const plain = p.optionTypes.length === 0 && !groupsFor(p.id, menu).some((g) => g.required);
    out.push({
      id: p.id,
      name: productText(p, "name", reader),
      photo: p.photos[0] ?? null,
      focus: p.photoFocus[0],
      unitPrice: unitPrice(p, null),
      listPrice: listPrice(p, null),
      maxQuantity: maxQuantity(p, null, maxPieces) || 1,
      quick: plain,
    });
    if (out.length >= max) break;
  }
  return out;
}

/** The item page's restaurant data (null for shops without restaurant features). */
export function dishData(product: StoreProduct, all: StoreProduct[], menu: StoreMenu | null, reader: Reader, now: number, maxPieces: number): DishData | null {
  if (!menu) return null;
  const byId = new Map(all.map((p) => [p.id, p]));
  const steps = product.kind === "deal" && menu.settings.dealsOn ? (menu.deals[product.id] ?? []) : [];
  const dealItems: Record<string, DealItemInfo> = {};
  for (const s of steps) {
    for (const i of s.items) {
      const p = byId.get(i.productId);
      if (p) dealItems[p.id] = { name: productText(p, "name", reader), photo: p.photos[0] ?? null, focus: p.photoFocus[0], canPick: canPickInDeal(p, now) };
    }
  }
  return {
    state: dishState(product, menu, all, now),
    groups: groupsFor(product.id, menu),
    steps,
    dealItems,
    goesWith: menu.settings.upsellsOn ? suggestionItems(product.goesWith, all, menu, reader, now, maxPieces) : [],
    badges: menu.settings.badgesOn,
    now,
  };
}

/** What a product card needs to know (undefined for shops without restaurant features). */
export function cardDish(p: StoreProduct, all: StoreProduct[], menu: StoreMenu | null, now: number): import("@/components/storefront/kit").CardDish | undefined {
  if (!menu) return undefined;
  const state = dishState(p, menu, all, now);
  return {
    state: state === "hidden" ? "soldOut" : state,
    from: p.avail?.from ?? null,
    needsPage: p.kind === "deal" || groupsFor(p.id, menu).some((g) => g.required),
    badges: menu.settings.badgesOn,
  };
}
