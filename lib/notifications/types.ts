/** One row of public.notification_outbox. */
export type OutboxRow = {
  id: string;
  created_at: string;
  shop_id: string;
  order_id: string; // empty for stock.back
  /** Step 14.4: the "Tell me when it's back" request (stock.back only). */
  wait_id: string | null;
  event_type: "order.created" | "order.confirmed" | "stock.back"; // order.confirmed = the customer's invoice email (Step 13.5)
  channel: "email" | "push";
  recipient: string; // email address, or device_push_tokens.id for push
  status: "pending" | "sending" | "sent" | "failed";
  attempts: number;
  last_error: string | null;
  claimed_at: string | null;
  sent_at: string | null;
  next_attempt_at: string; // back-off: 1 min, 10 min, 60 min after each failure
  sends: number; // +1 on each "Resend invoice email"
};

/** Everything a new-order message needs. */
export type OrderDetails = {
  orderId: string;
  orderNumber: number;
  displayNumber: string; // e.g. KF-0012
  shopName: string;
  shopSlug: string;
  customerName: string;
  customerPhone: string;
  method: "pickup" | "delivery" | "dine_in";
  table?: string | null; // dine-in
  address: string | null; // "Street, Neighbourhood, City, District, Governorate — details"
  notes: string | null;
  /** Step 10.1: gift wrap (+ price), gift message, delivery / pickup day, landmark. */
  extras: { label: string; value: string }[];
  paymentMethod: "cod" | "whish";
  items: { name: string; option: string | null; quantity: number; unitPrice: number; lineTotal: number }[];
  subtotal: number;
  discount: number;
  deliveryFee: number;
  total: number;
};

/** Max attempts per message (same as claim_notifications / notification_failed in the database). */
export const MAX_ATTEMPTS = 4;
