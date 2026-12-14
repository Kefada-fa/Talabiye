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

/** The short line under it at checkout ("Pay in cash when you pick it up."). */
export function paymentHint(method: string): string {
  return t.payment.hints[asMethod(method)];
}
