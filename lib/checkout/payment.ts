/**
 * How the customer pays, in words that fit the order type (checkout,
 * order page, WhatsApp message, new-order email, kitchen ticket):
 *   delivery → "Cash on delivery"   pickup → "Cash on pickup"
 *   dine-in  → "Pay at your table when you ask for the bill"
 * Dine-in never says "cash on delivery". Whish texts are ready for when
 * Whish is turned on (a later step). All texts in en.ts.
 */
import { t } from "../i18n";

export type OrderMethod = "delivery" | "pickup" | "dine_in";
export type PaymentMethod = "cod" | "whish";

const asMethod = (m: string): OrderMethod => (m === "pickup" || m === "dine_in" ? m : "delivery");

/** "Cash on pickup" / "Whish (or cash on delivery)" / "Pay at your table…". */
export function paymentText(method: string, payment: PaymentMethod = "cod"): string {
  return t.payment[asMethod(method)][payment === "whish" ? "whish" : "cod"];
}

/** The short line under it at checkout ("Pay in cash when you pick it up."). */
export function paymentHint(method: string): string {
  return t.payment.hints[asMethod(method)];
}
