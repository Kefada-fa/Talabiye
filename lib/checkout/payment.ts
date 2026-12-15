/**
 * How the customer pays, in words that fit the order type (checkout,
 * order page, WhatsApp message, new-order email, kitchen ticket):
 *   delivery → "Cash on delivery"   pickup → "Cash on pickup"
 *   dine-in  → "Pay at your table when you ask for the bill"
 * Dine-in never says "cash on delivery"; Whish is never offered for dine-in.
 * All texts in en.ts.
 */
import { t } from "../i18n";

export type OrderMethod = "delivery" | "pickup" | "dine_in";
/** Every way to pay (= the DB check on orders.payment_method). A new method = add it here + in the DB. */
export const PAYMENT_METHODS = ["cod", "whish"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export function isPaymentMethod(x: unknown): x is PaymentMethod {
  return typeof x === "string" && (PAYMENT_METHODS as readonly string[]).includes(x);
}

const asMethod = (m: string): OrderMethod => (m === "pickup" || m === "dine_in" ? m : "delivery");

/** "Cash on pickup" / "Whish (or cash on delivery)" / "Pay at your table…". */
export function paymentText(method: string, payment: PaymentMethod = "cod"): string {
  return t.payment[asMethod(method)][isPaymentMethod(payment) ? payment : "cod"];
}

/**
 * The payment words for the BACK OFFICE + receipt (S12-1): a counter sale was paid on the spot ("Paid in cash at the
 * counter" / "Paid by Whish"), never "Cash on pickup".
 */
export function shopPaymentText(o: { method: string; payment: PaymentMethod | string; source: string | null; total?: number }): string {
  const pay = isPaymentMethod(o.payment) ? o.payment : "cod";
  if (o.total === 0 && o.method !== "dine_in") return t.payment.nothing; // a free order
  if (o.source === "counter") return t.payment.counter[pay];
  return paymentText(o.method, pay);
}

/** "Change: $2.17 or 194,000 LBP" (LBP rounded to the nearest 1,000, at the rate of the sale). */
export function changeText(change: number, rate: number | null): string {
  const usd = `$${change.toFixed(2)}`;
  if (!rate || rate <= 0) return usd;
  const lbp = Math.round((change * rate) / 1000) * 1000;
  return `${usd} or ${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(lbp)} LBP`;
}

/** The short line under it at checkout ("Pay in cash when you pick it up."). */
export function paymentHint(method: string): string {
  return t.payment.hints[asMethod(method)];
}
