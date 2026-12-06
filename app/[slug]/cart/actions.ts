"use server";

import { freshenCart, type CartLine } from "@/lib/cart/fresh";
import { readChoices } from "@/lib/restaurant/choices";
import { getStoreMenu } from "@/lib/restaurant/store-data";
import { getProducts, getShopBySlug, isValidSlug } from "@/lib/storefront/data";
import { MAX_CART_LINES, MAX_QTY_PER_ITEM } from "@/lib/storefront/types";
import type { OrderType } from "@/lib/restaurant/order-type";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The cart asks for CURRENT prices + stock when it opens. Public data only
 * (the same the shop page shows); nothing is saved.
 */
export async function refreshCartAction(slug: string, raw: unknown): Promise<ReturnType<typeof freshenCart> | null> {
  if (typeof slug !== "string" || !isValidSlug(slug) || !Array.isArray(raw)) return null;
  const shop = await getShopBySlug(slug);
  if (!shop) return null;
  const lines: CartLine[] = raw
    .slice(0, MAX_CART_LINES)
    .filter((l): l is CartLine => !!l && typeof l === "object" && UUID.test(String((l as CartLine).productId)))
    .map((l) => ({
      productId: String(l.productId),
      variantId: l.variantId && UUID.test(String(l.variantId)) ? String(l.variantId) : null,
      name: String(l.name ?? "").slice(0, 300),
      optionText: l.optionText ? String(l.optionText).slice(0, 300) : null,
      unitPrice: Number(l.unitPrice) || 0,
      listPrice: Number(l.listPrice) || 0,
      quantity: Math.max(1, Math.min(MAX_QTY_PER_ITEM, Math.round(Number(l.quantity) || 1))),
      maxQuantity: Math.max(0, Math.min(MAX_QTY_PER_ITEM, Math.round(Number(l.maxQuantity) || 0))),
      imageUrl: typeof l.imageUrl === "string" ? l.imageUrl.slice(0, 500) : null,
      choices: readChoices(l.choices),
      choiceLines: Array.isArray(l.choiceLines) ? l.choiceLines.filter((x): x is string => typeof x === "string").slice(0, 20).map((x) => x.slice(0, 200)) : undefined,
    }));
  const [products, menu] = await Promise.all([getProducts(shop.id), getStoreMenu(shop.id)]);
  return freshenCart(lines, products, shop.maxPieces, menu, requestNow());
}

/** "Now" for this request. */
function requestNow(): number {
  return Date.now();
}

/**
 * "Available for" of the items in a cart (public data): the cart removes
 * lines the chosen order type can't have. place_order checks it too.
 */
export async function orderTypesAction(slug: string, ids: unknown): Promise<Record<string, OrderType[]> | null> {
  if (typeof slug !== "string" || !isValidSlug(slug) || !Array.isArray(ids)) return null;
  const shop = await getShopBySlug(slug);
  if (!shop) return null;
  const want = new Set(ids.slice(0, MAX_CART_LINES).filter((x): x is string => typeof x === "string" && UUID.test(x)));
  const out: Record<string, OrderType[]> = {};
  for (const p of await getProducts(shop.id)) if (want.has(p.id)) out[p.id] = p.orderTypes;
  return out;
}
