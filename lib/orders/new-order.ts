/**
 * "+ New order" (Live, Step 12 Part 3): the screen's arithmetic. The database (order_create → place_order in
 * shop mode → private.price_lines) decides the real prices, stock, coverage and fees; this only shows them.
 */
import { sumMoney } from "@/lib/format";
import type { OrderItemInput } from "@/lib/checkout/cart-input";
import type { DeliveryPrices } from "@/lib/delivery/price-lists";
import { areaDelivery } from "@/lib/storefront/areas";
import type { LineChoices } from "@/lib/restaurant/choices";

/** One line of the order being typed (same key rule as the cart: same item + other picks = another line). */
export type NewLine = {
  key: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  unitPrice: number; // item + add-ons + deal upgrades (what the screen shows; sent as expected_price)
  name: string;
  optionText: string | null;
  choices: LineChoices | null;
  choiceLines: string[];
  maxQuantity: number; // stock / safety cap at the time it was added
  /** Editing an order: the order line this is (its price stays the one the customer saw). */
  lineId?: string;
};

const cents = (n: number) => Math.round(n * 100);
const money = (c: number) => c / 100;

/** Adds a line (the same key = more of it, never above its max). */
export function addLine(lines: NewLine[], line: NewLine): NewLine[] {
  const i = lines.findIndex((l) => l.key === line.key);
  if (i < 0) return [...lines, { ...line, quantity: Math.min(line.quantity, line.maxQuantity) }];
  return lines.map((l, j) => (j === i ? { ...l, quantity: Math.min(l.quantity + line.quantity, line.maxQuantity), maxQuantity: line.maxQuantity } : l));
}

/** A new quantity (0 = removed). */
export function setQuantity(lines: NewLine[], key: string, quantity: number): NewLine[] {
  if (quantity <= 0) return lines.filter((l) => l.key !== key);
  return lines.map((l) => (l.key === key ? { ...l, quantity: Math.min(quantity, l.maxQuantity) } : l));
}

/** Pieces per item, for the ✓ + count on its photo. */
export function countByProduct(lines: NewLine[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.productId] = (out[l.productId] ?? 0) + l.quantity;
  return out;
}

/** Pieces of one item + option already in the order (all its lines: stock is shared). */
export function piecesOf(lines: NewLine[], productId: string, variantId: string | null): number {
  return lines.filter((l) => l.productId === productId && l.variantId === variantId).reduce((n, l) => n + l.quantity, 0);
}

export const itemsTotal = (lines: NewLine[]) => sumMoney(lines.map((l) => l.unitPrice * l.quantity));

/** Discount typed as a new total (items + delivery) or as a % of the items. */
export type DiscountInput = { mode: "none" | "amount" | "total" | "percent" | "free"; value: string };
/** extra = a new total ABOVE the order (items + delivery): what the shop may add to the item prices ("above"). */
export type DiscountResult = { amount: number; percent: number; total: number; extra: number; problem: "number" | "tooBig" | "above" | null };

export function discountFor(items: number, fee: number, d: DiscountInput): DiscountResult {
  const out = (amount: number, problem: DiscountResult["problem"] = null, extra = 0): DiscountResult => ({
    amount,
    percent: items > 0 ? Math.round((amount / items) * 1000) / 10 : 0,
    total: money(cents(items) - cents(amount) + cents(fee) + cents(extra)),
    extra,
    problem,
  });
  // A free order (on the house): every item comes off (the screen also takes the delivery fee to $0).
  if (d.mode === "free") return out(money(cents(items)));
  if (d.mode === "none" || d.value.trim() === "") return out(0);
  const v = Number(d.value.trim().replace(",", "."));
  if (!Number.isFinite(v) || v < 0) return out(0, "number");
  if (d.mode === "amount") {
    if (cents(v) > cents(items)) return out(0, "tooBig");
    return out(money(cents(v)));
  }
  if (d.mode === "percent") {
    if (v > 100) return out(0, "tooBig");
    return out(money(Math.round((cents(items) * v) / 100)));
  }
  // A new total: the discount is what comes off the items (never more than the items).
  const amount = cents(items) + cents(fee) - cents(v);
  if (amount < 0) return out(0, "above", money(-amount));
  if (amount > cents(items)) return out(0, "tooBig");
  return out(money(amount));
}

/** The delivery fee from the list customers pay (= place_order): null = choose the place first. */
export type DeliveryQuote = { fee: number | null; covered: boolean | null; free: boolean };

export function deliveryQuote(
  prices: DeliveryPrices | null,
  place: { areaId: string | null; governorate: string | null },
  items: number,
): DeliveryQuote {
  if (!prices) return { fee: null, covered: null, free: false };
  const shop = { freeDeliveryOn: prices.freeOn, freeDeliveryAbove: prices.freeAbove };
  const freeShop = prices.freeOn && prices.freeAbove !== null && items >= prices.freeAbove;
  if (prices.mode === "fixed") return { fee: freeShop ? 0 : prices.fixedFee, covered: true, free: freeShop };
  if (prices.mode === "governorate") {
    if (!place.governorate) return { fee: null, covered: null, free: false };
    const fee = prices.fees[place.governorate];
    if (fee === undefined) return { fee: null, covered: false, free: false };
    return { fee: freeShop ? 0 : fee, covered: true, free: freeShop };
  }
  const area = prices.areas.find((a) => a.id === place.areaId);
  if (!area) return { fee: null, covered: null, free: false };
  const r = areaDelivery(shop, area, items);
  return { fee: r.fee, covered: true, free: r.free };
}

/** The minimum order (website rule): only a warning for orders the shop enters. */
export function belowMinimum(min: number | null, items: number): boolean {
  return min !== null && min > 0 && items < min;
}

/** The lines as order_create's items (expected_price = the price on screen). */
export function toItems(lines: NewLine[]): OrderItemInput[] {
  return lines.map((l) => ({
    product_id: l.productId,
    variant_id: l.variantId,
    quantity: l.quantity,
    expected_price: Math.round(l.unitPrice * 100) / 100,
    ...(l.choices
      ? {
          choices: {
            addons: l.choices.addons.map((a) => ({ group_id: a.groupId, option_id: a.optionId })),
            removals: l.choices.removals,
            note: l.choices.note.trim(),
            deal: l.choices.deal.map((d) => ({ step_id: d.stepId, product_id: d.productId })),
          },
        }
      : {}),
  }));
}
