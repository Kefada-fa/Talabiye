/**
 * Can a dish be ordered right now? Shared by the shop page, the item page,
 * the cart check and (Part C) the checkout. Pure functions.
 */
import { isAvailable, isOnSale } from "../storefront/pricing";
import type { StoreProduct } from "../storefront/types";
import { availabilityView, soldOutNow } from "./menu";
import type { StoreDealStep, StoreMenu } from "./choices";

/**
 * ok = can be added · soldOut = shown with "Sold out" · later = shown with
 * "Available from 7:00" · hidden = not shown at all (outside its hours with
 * "hide", or a meal deal that isn't complete / deals are off).
 */
export type DishState = "ok" | "soldOut" | "later" | "hidden";

export function dishState(p: StoreProduct, menu: StoreMenu | null, all: StoreProduct[], now: number): DishState {
  if (p.kind === "deal") {
    if (!menu || !menu.settings.dealsOn) return "hidden";
    const steps = menu.deals[p.id] ?? [];
    if (!dealComplete(steps, all, now)) return "hidden";
  }
  const hours = availabilityView(p.avail, now);
  if (hours === "hidden") return "hidden";
  if (soldOutNow(p.soldOutUntil, now) || !isAvailable(p)) return "soldOut";
  return hours === "later" ? "later" : "ok";
}

/** An item that can be chosen inside a meal deal right now. */
export function canPickInDeal(p: StoreProduct | undefined, now: number): boolean {
  return !!p && p.kind === "item" && !soldOutNow(p.soldOutUntil, now) && isAvailable(p) && availabilityView(p.avail, now) === "ok";
}

/** 2–4 steps, each with at least one item that can be chosen now. */
export function dealComplete(steps: StoreDealStep[], all: StoreProduct[], now: number): boolean {
  const byId = new Map(all.map((x) => [x.id, x]));
  return steps.length >= 2 && steps.length <= 4 && steps.every((s) => s.items.some((i) => canPickInDeal(byId.get(i.productId), now)));
}

/** The items customers see (hidden ones left out), in the shop's order. */
export function visibleDishes(products: StoreProduct[], menu: StoreMenu | null, now: number): StoreProduct[] {
  return products.filter((p) => dishState(p, menu, products, now) !== "hidden");
}

/** "Today's specials": meal deals + items on sale that can be seen now (not sold out), max 10, in menu order. */
export function specialItems(products: StoreProduct[], all: StoreProduct[], menu: StoreMenu | null, now: number, max = 10): StoreProduct[] {
  return [...products]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
    .filter((p) => (p.kind === "deal" || isOnSale(p)) && ["ok", "later"].includes(dishState(p, menu, all, now)))
    .slice(0, max);
}
