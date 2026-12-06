/**
 * "Fresh cart": when the cart opens, compare what the customer saved with
 * the shop's CURRENT items (price, sale end, stock, still for sale).
 * Pure function (no database, no browser): the server action loads the
 * items, the cart applies the result. place_order still checks again.
 */
import { listPrice, maxQuantity, optionText, unitPrice } from "../storefront/pricing";
import type { StoreProduct } from "../storefront/types";
import { choiceProblems, choicesTotal, groupsFor, hasChoices, missingDealSteps, type LineChoices, type StoreMenu } from "../restaurant/choices";
import { canPickInDeal } from "../restaurant/dish";
import { soldOutNow } from "../restaurant/menu";

export type CartLine = {
  productId: string;
  variantId: string | null;
  name: string;
  optionText: string | null;
  unitPrice: number;
  listPrice: number;
  quantity: number;
  maxQuantity: number;
  imageUrl: string | null;
  choices?: LineChoices | null;
  choiceLines?: string[];
  tvaExempt?: boolean; // for the cart's TVA line (place_order decides)
};

export type CartChange =
  | { kind: "price"; productId: string; variantId: string | null; name: string; oldPrice: number; newPrice: number }
  | { kind: "stock"; productId: string; variantId: string | null; name: string; available: number }
  | { kind: "gone"; productId: string; variantId: string | null; name: string };

/** The refreshed lines + what changed (for the notice). */
export function freshenCart(
  lines: CartLine[],
  products: StoreProduct[],
  maxPieces?: number | null,
  menu: StoreMenu | null = null,
  now: number = Date.now(),
): { lines: CartLine[]; changes: CartChange[] } {
  const byId = new Map(products.map((p) => [p.id, p]));
  const out: CartLine[] = [];
  const changes: CartChange[] = [];
  for (const line of lines) {
    const p = byId.get(line.productId);
    const variant = p && line.variantId ? (p.variants.find((v) => v.id === line.variantId) ?? null) : null;
    // Gone: item hidden / deleted, or its option no longer exists.
    if (!p || (line.variantId && !variant) || (!line.variantId && p.variants.length > 0)) {
      changes.push({ kind: "gone", productId: line.productId, variantId: line.variantId, name: line.name });
      continue;
    }
    // Restaurant: sold out today, a choice that's gone / sold out, a meal deal that changed.
    const groups = groupsFor(p.id, menu);
    const steps = p.kind === "deal" ? (menu?.settings.dealsOn ? (menu.deals[p.id] ?? []) : []) : [];
    const c = hasChoices(line.choices) ? line.choices : null;
    const choicesBroken =
      (c ? choiceProblems(groups, c, now).length > 0 : groups.some((g) => g.required)) ||
      (p.kind === "deal" && (steps.length < 2 || missingDealSteps(steps, c?.deal ?? [], (id) => canPickInDeal(byId.get(id), now)).length > 0));
    const max = maxQuantity(p, variant, maxPieces);
    if (max <= 0 || soldOutNow(p.soldOutUntil, now) || choicesBroken) {
      changes.push({ kind: "gone", productId: line.productId, variantId: line.variantId, name: line.name });
      continue;
    }
    const extra = choicesTotal(groups, steps, c);
    const price = Math.round((unitPrice(p, variant) + extra) * 100) / 100;
    if (Math.round(price * 100) !== Math.round(line.unitPrice * 100)) {
      changes.push({ kind: "price", productId: line.productId, variantId: line.variantId, name: line.name, oldPrice: line.unitPrice, newPrice: price });
    }
    let quantity = line.quantity;
    if (quantity > max) {
      quantity = max;
      changes.push({ kind: "stock", productId: line.productId, variantId: line.variantId, name: line.name, available: max });
    }
    out.push({
      ...line,
      name: p.name,
      optionText: optionText(p, variant) ?? line.optionText,
      unitPrice: price,
      listPrice: Math.round((listPrice(p, variant) + extra) * 100) / 100,
      quantity,
      maxQuantity: max,
      imageUrl: p.photos[0] ?? line.imageUrl,
      tvaExempt: p.tvaExempt,
    });
  }
  return { lines: out, changes };
}
