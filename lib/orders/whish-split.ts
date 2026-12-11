/**
 * Whish = items only (shop setting, migration 20261225100000). A Whish DELIVERY order is paid in
 * two parts: the customer sends total − delivery fee on Whish and pays the delivery fee in cash to
 * the driver (a delivery company keeps that fee). Same rules as private.whish_cash / cash_part.
 */
export type SplitOrder = {
  status: string;
  method: string;
  payment: string; // "cod" | "whish"
  total: number;
  deliveryFee: number;
  /** The order was placed while the shop had "Whish = items only" on. */
  itemsOnly: boolean;
  deposit?: { status: string; amount: number };
};

const cents = (n: number) => Math.round(n * 100) / 100;

/** The cash part of a Whish order (the delivery fee) — 0 for pickup, full-Whish and cash orders. */
export function whishCash(o: Pick<SplitOrder, "payment" | "itemsOnly" | "method" | "deliveryFee">): number {
  return o.payment === "whish" && o.itemsOnly && o.method === "delivery" ? cents(Math.max(0, o.deliveryFee)) : 0;
}

/** What the customer sends on Whish. */
export function whishAmount(o: Pick<SplitOrder, "payment" | "itemsOnly" | "method" | "deliveryFee" | "total">): number {
  return cents(Math.max(0, o.total - whishCash(o)));
}

/** What the courier collects at the door (0 once paid). */
export function cashPart(o: SplitOrder): number {
  if (o.status === "paid") return 0;
  const cash = whishCash(o);
  if (cash > 0) return cash;
  const dep = o.deposit?.status === "paid" ? o.deposit.amount : 0;
  return cents(Math.max(0, o.total - dep));
}
