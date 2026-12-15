/*
 * Step 12 Part 7: Exchange. The same rules as public.order_exchange (the database decides again). Pure, unit-tested.
 */

const cents = (n: number) => Math.round(n * 100) / 100 || 0; // never -0

export type ExchangeBlock = "restaurant" | "locked" | "late" | "open" | null;

/** The last moment an order can be exchanged (null = no limit). */
export function exchangeUntil(finishedAt: string | null, days: number | null): Date | null {
  if (days === null || !finishedAt) return null;
  const t = Date.parse(finishedAt);
  return Number.isFinite(t) ? new Date(t + days * 86_400_000) : null;
}

/** Why "Exchange" can't be offered (null = it can). */
export function exchangeBlock(
  o: { restaurant: boolean; method: string; stage: string | null; status: string; tableRound: boolean; finishedAt: string | null; days: number | null; openExchange?: string | null },
  now: Date = new Date(),
): ExchangeBlock {
  if (o.restaurant) return "restaurant";
  if (o.tableRound || (o.method !== "delivery" && o.method !== "pickup")) return "locked";
  if (o.stage !== "delivered" && o.stage !== "picked_up") return "locked";
  if (o.status !== "pending" && o.status !== "paid") return "locked";
  const until = exchangeUntil(o.finishedAt, o.days);
  if (until && until.getTime() < now.getTime()) return "late";
  if (o.openExchange) return "open";
  return null;
}

/** An exchange not settled yet: not cancelled / refused / returned, and not (delivered or picked up AND paid). */
export function exchangeOpen(e: { status: string; stage: string | null }): boolean {
  if (e.status === "cancelled" || e.status === "refused" || e.stage === "returned") return false;
  return !(e.status === "paid" && (e.stage === "delivered" || e.stage === "picked_up"));
}

/**
 * The totals lines of an exchange order as the owner thinks of them: the FULL credit and the fee as typed.
 * (The database stores discount = min(credit, items) and takes the rest off the delivery fee.)
 * Normal orders: the shop's discount and the delivery fee as stored.
 */
export function totalsView(o: { exchangeOf: string | null; exchangeCredit: number | null; exchangeFee: number | null; shopDiscount: number; deliveryFee: number; subtotal?: number; total?: number }) {
  if (o.exchangeOf && o.exchangeCredit !== null) {
    return { credit: o.exchangeCredit, discount: 0, fee: o.exchangeFee ?? o.deliveryFee, free: false };
  }
  // A free order (on the house): every item off, nothing to pay → its line says "Free order".
  const free = o.total === 0 && o.subtotal !== undefined && o.subtotal > 0 && o.shopDiscount >= o.subtotal;
  return { credit: 0, discount: o.shopDiscount, fee: o.deliveryFee, free };
}

/** What the customer really paid per $1 of item price (discount off, TVA added on top in). */
export function creditFactor(o: { subtotal: number; discount: number; tvaAdded: number }): number {
  return o.subtotal > 0 ? (o.subtotal - o.discount + o.tvaAdded) / o.subtotal : 0;
}

/** The credit for pieces given back (rounded per line, like the database). */
export const lineCredit = (unitPrice: number, quantity: number, factor: number): number => cents(unitPrice * quantity * factor);

/**
 * The new order's money: the credit comes off the new items, then off the exchange delivery fee;
 * what is still left = a refund. pays = what the customer pays (TVA on top not counted here).
 */
export function exchangeMoney(credit: number, items: number, fee: number): { discount: number; fee: number; pays: number; refund: number } {
  const discount = cents(Math.min(credit, items));
  const spill = cents(credit - discount);
  const feeOff = cents(Math.min(spill, fee));
  return { discount, fee: cents(fee - feeOff), pays: cents(items - discount + fee - feeOff), refund: cents(spill - feeOff) };
}
