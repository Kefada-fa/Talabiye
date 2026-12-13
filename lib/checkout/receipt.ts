import "server-only";

/**
 * Order receipt for the success page.
 *
 * Created by the checkout server action from place_order's reply and stored
 * in a short-lived, httpOnly cookie that only works on that one order page
 * (/<shop>/order/<number>). The success page shows ONLY what is in the
 * visitor's own cookie — it never reads orders from the database — so
 * typing another order number in the URL shows nothing.
 */

export const RECEIPT_COOKIE = "order_receipt";
export const RECEIPT_MAX_AGE_SECONDS = 30 * 60; // 30 minutes

export type ReceiptLine = {
  name: string;
  option: string | null; // "Flavor: Chocolate"
  quantity: number;
  lineTotal: number;
  extras?: string[]; // restaurant picks ("Drink: Cola", "No onions"…)
  /** One unit of this line is the loyalty reward ("FREE (reward)"). */
  free?: boolean;
};

export type Receipt = {
  v: 2;
  slug: string;
  shopName: string;
  whatsapp: string | null;
  orderNumber: number; // used in the URL
  displayNumber: string; // shown to people, e.g. KF-0012
  items: ReceiptLine[];
  moreItems: number; // lines left out to keep the cookie small
  subtotal: number;
  deliveryFee: number;
  freeDelivery: boolean;
  total: number;
  customerName: string;
  method: "pickup" | "delivery" | "dine_in";
  place: string | null; // "Beirut, Beirut, Achrafieh"
  paymentMethod: "cod" | "whish";
  /** Whish: when the money should be sent by (ISO). */
  whishDueAt?: string | null;
  // Step 10.1 (older receipts don't have them)
  extraFees?: { label: string; amount: number }[];
  giftWrap?: boolean;
  giftMessage?: string | null;
  fulfilDate?: string | null; // YYYY-MM-DD
  // Restaurant (10b)
  fulfilTime?: string | null; // "18:30" (order for later)
  table?: string | null; // dine-in table
  pin?: { lat: number; lng: number } | null; // optional map pin (delivery)
  // TVA (10b+, null = off) + ≈ LBP of the total (the shop's rate)
  tva?: { rate: number; included: boolean; amount: number; added: number; number: string | null } | null;
  lbpRate?: number | null;
  /** This order's tracking token (Step 11: "Track your order"). */
  trackToken?: string | null;
  /** Whish = items only: the delivery fee paid in cash on delivery (0 / missing = none). */
  whishCash?: number;
  /** Loyalty reward (a discount already in the total). */
  reward?: { label: string; amount: number } | null;
  /** The order has an email: "See your rewards and orders: My account" (never signs anyone in). */
  account?: boolean;
};

/** The order page address: base = "" on the shop subdomain, "/<slug>" on the main domain. */
export function receiptPath(base: string, orderNumber: number) {
  return `${base}/order/${orderNumber}`;
}

const MAX_COOKIE_CHARS = 3500; // browsers allow ~4KB per cookie

export function encodeReceipt(receipt: Receipt): string {
  const encode = (r: Receipt) => Buffer.from(JSON.stringify(r), "utf8").toString("base64url");
  let value = encode(receipt);
  // Very large orders: keep the first lines, count the rest.
  const r = { ...receipt, items: [...receipt.items] };
  while (value.length > MAX_COOKIE_CHARS && r.items.length > 1) {
    r.items.pop();
    r.moreItems += 1;
    value = encode(r);
  }
  return value;
}

export function decodeReceipt(value: string | undefined): Receipt | null {
  if (!value) return null;
  try {
    const r = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Receipt;
    if (r?.v !== 2 || typeof r.slug !== "string" || !Number.isInteger(r.orderNumber)) return null;
    if (!Array.isArray(r.items) || typeof r.displayNumber !== "string") return null;
    return r;
  } catch {
    return null;
  }
}
