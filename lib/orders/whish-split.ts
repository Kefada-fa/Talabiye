/**
 * Whish = items only (migrations 20261225100000 + 20261226100000), ONLY for shops that deliver with a
 * delivery COMPANY. The delivery fee is the company's: it is not part of the shop's order (delivery_fee
 * 0, total = the items) and is kept in orders.courier_fee — the back office never shows it; the
 * customer's pages add it back ("pay it in cash to the driver"). Same rules as private.whish_cash /
 * private.cash_part / private.balance_line.
 */
export type DeliveryBy = "company" | "own" | "both";

/** The setting can only be used by shops delivering with a company (own drivers: Whish = everything). */
export const itemsOnlyAllowed = (by: DeliveryBy | string | null | undefined): boolean => by === "company";

/** Shop setting + how the shop delivers → is this checkout "items only"? */
export const itemsOnlyActive = (setting: boolean, by: DeliveryBy | string | null | undefined): boolean => setting && itemsOnlyAllowed(by);

export type SplitOrder = {
  status: string;
  payment: string; // "cod" | "whish"
  /** The order was placed "items only" (orders.whish_items_only). */
  itemsOnly: boolean;
  /** The company's delivery fee the customer pays in cash (orders.courier_fee). */
  courierFee: number | null;
  /** The SHOP's total (the items, without the company's fee). */
  total: number;
  deposit?: { status: string; amount: number };
};

const cents = (n: number) => Math.round(n * 100) / 100;

/** The customer's cash for the delivery company (items-only Whish orders), 0 otherwise. */
export function courierCash(o: Pick<SplitOrder, "payment" | "itemsOnly" | "courierFee">): number {
  return o.payment === "whish" && o.itemsOnly ? cents(Math.max(0, o.courierFee ?? 0)) : 0;
}

/** What the SHOP collects at the door through its courier: 0 once paid and for items-only Whish orders. */
export function shopCollect(o: SplitOrder): number {
  if (o.status === "paid") return 0;
  if (o.payment === "whish" && o.itemsOnly) return 0;
  const dep = o.deposit?.status === "paid" ? o.deposit.amount : 0;
  return cents(Math.max(0, o.total - dep));
}

/** What the customer pays in all: the shop's total + the company's fee. */
export const customerTotal = (o: Pick<SplitOrder, "total" | "courierFee">): number => cents(o.total + (o.courierFee ?? 0));

/**
 * What the CUSTOMER sees for an items-only Whish order: never one "Total" that mixes the two —
 * "On Whish $14" + "Cash to the driver (delivery fee) $4". `total` = everything the customer pays
 * (items + the company's fee). Null when nothing goes to the driver (not split, or free delivery).
 */
export function customerSplit(total: number, courierFee: number | null | undefined): { whish: number; cash: number } | null {
  const cash = cents(Math.max(0, courierFee ?? 0));
  if (cash <= 0) return null;
  return { whish: cents(Math.max(0, total - cash)), cash };
}

/** The delivery fee TVA is worked out on: none when the courier keeps it (items-only Whish). */
export const taxedDelivery = (fee: number, courierKeepsFee: boolean): number => (courierKeepsFee ? 0 : fee);

/**
 * THE Whish amount of an order, from its SNAPSHOT (never from today's shop setting):
 *   - items only (orders.whish_items_only): Whish = the shop's total (the items), + the delivery fee
 *     in cash to the driver (orders.courier_fee);
 *   - full amount (placed before the setting, own drivers, or setting off): Whish = everything,
 *     delivery included (`full` = there was a delivery fee in it — staff see "full amount (incl. delivery)").
 * `shopTotal` = orders.total (the shop's order); a paid deposit comes off. Null for cash orders.
 */
export function whishDue(o: {
  payment: string;
  itemsOnly: boolean;
  shopTotal: number;
  courierFee: number | null;
  deliveryFee: number;
  depositPaid?: number;
}): { amount: number; cashFee: number; full: boolean } | null {
  if (o.payment !== "whish") return null;
  const amount = cents(Math.max(0, o.shopTotal - (o.depositPaid ?? 0)));
  if (o.itemsOnly) return { amount, cashFee: cents(Math.max(0, o.courierFee ?? 0)), full: false };
  return { amount, cashFee: 0, full: o.deliveryFee > 0 };
}
