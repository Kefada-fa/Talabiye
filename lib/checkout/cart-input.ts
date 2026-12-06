/**
 * The cart a browser sends (checkout, table rounds) → place_order's item
 * list. Anyone can post anything, so the shape is checked here; the
 * database checks what it means (prices, stock, picks).
 */
import { readChoices } from "@/lib/restaurant/choices";
import { MAX_CART_LINES, MAX_QTY_PER_ITEM } from "@/lib/storefront/types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// expected_price = the unit price the customer saw in the cart; place_order
// refuses (saves nothing) if the real price is different.
type OrderChoices = {
  addons: { group_id: string; option_id: string }[];
  removals: string[];
  note: string;
  deal: { step_id: string; product_id: string }[];
};
export type OrderItemInput = { product_id: string; variant_id: string | null; quantity: number; expected_price?: number; choices?: OrderChoices };
export type ParsedCart = { items: OrderItemInput[]; keys: string[] };

/** Turns the cart sent by the browser into place_order's item list (or null). */
export function parseCart(raw: FormDataEntryValue | null): ParsedCart | null {
  if (typeof raw !== "string" || raw.length > 60_000) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || data.length === 0 || data.length > MAX_CART_LINES) return null;
    const items: OrderItemInput[] = [];
    const keys: string[] = [];
    for (const entry of data) {
      const e = entry as Record<string, unknown>;
      const productId = e?.productId;
      const variantId = e?.variantId ?? null;
      const quantity = e?.quantity;
      if (typeof productId !== "string" || !UUID_RE.test(productId)) return null;
      // Restaurant picks (place_order checks what they mean).
      const picks = e?.choices === undefined || e?.choices === null ? null : readChoices(e.choices);
      if (e?.choices && !picks) return null;
      const key = typeof e?.key === "string" && e.key.length <= 4000 ? e.key : "";
      if (variantId !== null && (typeof variantId !== "string" || !UUID_RE.test(variantId))) return null;
      if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_QTY_PER_ITEM) return null;
      const price = e?.unitPrice;
      if (price !== undefined && (typeof price !== "number" || !Number.isFinite(price) || price < 0 || price > 1000000)) return null;
      items.push({
        product_id: productId,
        variant_id: variantId as string | null,
        quantity: quantity as number,
        ...(typeof price === "number" ? { expected_price: Math.round(price * 100) / 100 } : {}),
        ...(picks
          ? {
              choices: {
                addons: picks.addons.map((a) => ({ group_id: a.groupId, option_id: a.optionId })),
                removals: picks.removals,
                note: picks.note.trim(),
                deal: picks.deal.map((d) => ({ step_id: d.stepId, product_id: d.productId })),
              },
            }
          : {}),
      });
      keys.push(key);
    }
    return { items, keys };
  } catch {
    return null;
  }
}

