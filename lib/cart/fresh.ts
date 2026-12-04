/**
 * "Fresh cart": when the cart opens, compare what the customer saved with
 * the shop's CURRENT items (price, sale end, stock, still for sale).
 * Pure function (no database, no browser): the server action loads the
 * items, the cart applies the result. place_order still checks again.
 */
import { listPrice, maxQuantity, optionText, unitPrice } from "../storefront/pricing";
import type { StoreProduct } from "../storefront/types";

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
};

export type CartChange =
  | { kind: "price"; productId: string; variantId: string | null; name: string; oldPrice: number; newPrice: number }
  | { kind: "stock"; productId: string; variantId: string | null; name: string; available: number }
  | { kind: "gone"; productId: string; variantId: string | null; name: string };

/** The refreshed lines + what changed (for the notice). */
export function freshenCart(lines: CartLine[], products: StoreProduct[], maxPieces?: number | null): { lines: CartLine[]; changes: CartChange[] } {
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
    const max = maxQuantity(p, variant, maxPieces);
    if (max <= 0) {
      changes.push({ kind: "gone", productId: line.productId, variantId: line.variantId, name: line.name });
      continue;
    }
    const price = unitPrice(p, variant);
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
      listPrice: listPrice(p, variant),
      quantity,
      maxQuantity: max,
      imageUrl: p.photos[0] ?? line.imageUrl,
    });
  }
  return { lines: out, changes };
}
