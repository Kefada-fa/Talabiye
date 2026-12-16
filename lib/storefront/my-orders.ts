/*
 * The shapes of My account's orders + saved addresses (read from account_view, server-only).
 * The phone "My orders" link (sf_my cookie) is gone: customers sign in with their email
 * (lib/account/session.ts).
 */
export type MyItem = { name: string; option: string | null; quantity: number; unitPrice: number; photo: string | null; productId: string | null; variantId: string | null };
export type MyOrder = {
  number: string;
  createdAt: string;
  method: "delivery" | "pickup" | "dine_in";
  table: string | null;
  status: string;
  stage: string | null;
  total: number;
  /** Whish = items only: what went on Whish (the rest is cash to the driver). Null = not Whish. */
  whishAmount: number | null;
  whishReceived: boolean;
  trackToken: string | null;
  items: MyItem[];
  rated: boolean;
  reviewToken: string | null;
  /** Step 13.3: the private invoice link's token. */
  invoiceToken: string | null;
};
export type MyAddress = {
  id: string; label: string | null; governorate: string | null; district: string | null; city: string | null;
  neighbourhood: string | null; area_id: string | null; area_name: string | null; street: string | null; building: string | null;
  floor: string | null; apartment: string | null; details: string | null; landmark: string | null;
};

const str = (x: unknown) => (typeof x === "string" ? x : null);

export function readOrders(v: unknown): MyOrder[] {
  return ((Array.isArray(v) ? v : []) as Record<string, unknown>[]).map((o) => ({
    number: String(o.number ?? ""),
    createdAt: String(o.created_at),
    method: o.method === "pickup" ? "pickup" : o.method === "dine_in" ? "dine_in" : "delivery",
    table: str(o.table),
    status: String(o.status),
    stage: str(o.stage),
    total: Number(o.total ?? 0),
    whishAmount: o.whish_amount == null ? null : Number(o.whish_amount),
    whishReceived: o.whish_received === true,
    trackToken: str(o.track_token),
    items: ((o.items ?? []) as Record<string, unknown>[]).map((i) => ({
      name: String(i.name ?? ""),
      option: str(i.option),
      quantity: Number(i.quantity ?? 1),
      unitPrice: Number(i.unit_price ?? 0),
      photo: str(i.photo),
      productId: str(i.product_id),
      variantId: str(i.variant_id),
    })),
    rated: o.rated === true,
    reviewToken: str(o.review_token),
    invoiceToken: str(o.invoice_token),
  }));
}

export function readAddresses(v: unknown): MyAddress[] {
  return ((Array.isArray(v) ? v : []) as Record<string, unknown>[]).map((a) => ({
    id: String(a.id),
    label: str(a.label), governorate: str(a.governorate), district: str(a.district), city: str(a.city),
    neighbourhood: str(a.neighbourhood), area_id: str(a.area_id), area_name: str(a.area_name), street: str(a.street),
    building: str(a.building), floor: str(a.floor), apartment: str(a.apartment), details: str(a.details), landmark: str(a.landmark),
  }));
}
