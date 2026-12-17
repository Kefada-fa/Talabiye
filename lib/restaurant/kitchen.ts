import "server-only";
import { kitchenChangeText } from "./kitchen-text";
import { uniqueParts } from "@/lib/orders/address";
import { createClient } from "@/lib/supabase/server";
import { fill, t } from "@/lib/i18n";
import { changeText, shopPaymentText } from "@/lib/checkout/payment";

/**
 * The kitchen screen's orders (Restaurant mode): to cook (new / preparing) / ready,
 * read with the member's OWN session (RLS: only their shop). Order lines
 * use an explicit column list (never cost / extras_cost).
 */
export type KitchenState = "new" | "preparing" | "ready";

export type KitchenLine = {
  name: string;
  option: string | null;
  quantity: number;
  addons: string[];
  removals: string[];
  note: string | null;
  deal: { step: string; item: string }[];
  /** One unit is the customer's loyalty reward: "FREE (reward)". */
  free: boolean;
};

export type KitchenOrder = {
  id: string;
  number: string; // KF-0012
  state: KitchenState;
  status: string;
  method: "delivery" | "pickup" | "dine_in";
  table: string | null;
  round: number | null; // a table bill's round (Part B)
  changed: string | null; // staff changed it after it reached the kitchen: what changed
  day: string | null; // scheduled day (YYYY-MM-DD)
  time: string | null; // scheduled slot "18:30"
  createdAt: string;
  readyAt: string | null;
  prep: number | null;
  notes: string | null;
  customer: string | null;
  address: string | null; // "Hamra · Bliss St, Rose Bldg, floor 4" (delivery)
  extraMinutes: number | null; // the delivery area's extra minutes
  pin: { lat: number; lng: number } | null; // optional map pin
  payment: string; // "Cash on delivery" / "Cash on pickup" / "Pay at your table…" / "Paid in cash at the counter"
  source: string | null;
  lines: KitchenLine[];
};

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);

function readLine(r: Record<string, unknown>): KitchenLine {
  const addons = Array.isArray(r.addons)
    ? (r.addons as Record<string, unknown>[]).map((a) => (typeof a?.name === "string" ? a.name : "")).filter(Boolean)
    : [];
  const deal = Array.isArray(r.deal_choices)
    ? (r.deal_choices as Record<string, unknown>[]).map((d) => ({ step: String(d?.step ?? ""), item: String(d?.item ?? "") }))
    : [];
  return {
    name: String(r.name ?? ""),
    option: typeof r.option_label === "string" ? r.option_label : null,
    quantity: Number(r.quantity ?? 1),
    addons,
    removals: strings(r.removals),
    note: typeof r.kitchen_note === "string" ? r.kitchen_note : null,
    deal,
    free: r.reward_free === true,
  };
}

export function readKitchenOrder(o: Record<string, unknown>): KitchenOrder {
  const customer = o.customers as { name?: string } | null;
  return {
    id: String(o.id),
    number: String(o.display_number ?? ""),
    state: (o.kitchen_state as KitchenState) ?? "new",
    status: String(o.status ?? ""),
    method: (o.method as KitchenOrder["method"]) ?? "delivery",
    table: typeof o.table_number === "string" ? o.table_number : null,
    round: typeof o.round_no === "number" ? o.round_no : null,
    changed: typeof o.kitchen_changed_at === "string" ? (typeof o.kitchen_change_note === "string" ? kitchenChangeText(o.kitchen_change_note) : "") : null,
    day: typeof o.fulfil_date === "string" ? o.fulfil_date : null,
    time: typeof o.fulfil_time === "string" ? o.fulfil_time.slice(0, 5) : null,
    createdAt: String(o.created_at),
    readyAt: typeof o.ready_at === "string" ? o.ready_at : null,
    prep: typeof o.prep_minutes === "number" ? o.prep_minutes : null,
    notes: typeof o.notes === "string" ? o.notes : null,
    customer: customer?.name ?? (typeof o.guest_name === "string" ? o.guest_name : null),
    address:
      o.method === "delivery"
        ? (() => {
            const seen = new Set<string>();
            return [
              uniqueParts([o.area_name ?? o.city], seen).join(""),
              uniqueParts([o.street, o.building, o.floor && `${t.backoffice.restaurant.kitchen.floor} ${o.floor}`, o.apartment], seen).join(", "),
            ].filter(Boolean).join(" · ") || null;
          })()
        : null,
    extraMinutes: typeof o.area_extra_minutes === "number" && o.area_extra_minutes > 0 ? o.area_extra_minutes : null,
    payment: shopPaymentText({ method: String(o.method ?? "delivery"), payment: o.payment_method === "whish" ? "whish" : "cod", source: typeof o.source === "string" ? o.source : null }),
    source: typeof o.source === "string" ? o.source : null,
    pin: o.lat != null && o.lng != null ? { lat: Number(o.lat), lng: Number(o.lng) } : null,
    lines: ((o.order_items ?? []) as Record<string, unknown>[]).map(readLine),
  };
}

export const KITCHEN_SELECT =
  "id, display_number, kitchen_state, status, method, source, table_number, round_no, guest_name, kitchen_changed_at, kitchen_change_note, fulfil_date, fulfil_time, created_at, ready_at, prep_minutes, notes, " +
  "payment_method, area_name, area_extra_minutes, city, street, building, floor, apartment, lat, lng, " +
  "customers (name), order_items (name, option_label, quantity, addons, removals, kitchen_note, deal_choices, reward_free, created_at)";

/** Orders on the kitchen screen (last 2 days, oldest first). */
export async function getKitchenOrders(shopId: string): Promise<KitchenOrder[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("orders")
    .select(KITCHEN_SELECT)
    .eq("shop_id", shopId)
    .in("kitchen_state", ["new", "preparing", "ready"])
    // Only confirmed orders reach the kitchen (Live → Orders confirms them).
    .in("stage", ["confirmed", "preparing", "ready"])
    .in("status", ["unconfirmed", "pending", "paid"])
    .gte("created_at", new Date(Date.now() - 2 * 86_400_000).toISOString())
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) {
    console.error("[kitchen]", error.message);
    return null;
  }
  return ((data ?? []) as unknown as Record<string, unknown>[]).map(readKitchenOrder);
}

/** One order for the printed ticket (any kitchen state). */
export async function getKitchenOrder(orderId: string): Promise<(KitchenOrder & { shopId: string }) | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("orders").select(`${KITCHEN_SELECT}, shop_id`).eq("id", orderId).maybeSingle();
  if (!data) return null;
  const row = data as unknown as Record<string, unknown>;
  return { ...readKitchenOrder(row), shopId: String(row.shop_id) };
}

// ---------------------------------------------------------------------
// The CUSTOMER's receipt (80 mm, with prices): goes with the delivery /
// pickup bag, or to the table. Member's own session (RLS); order lines
// read with an explicit column list (never cost / extras_cost).
// ---------------------------------------------------------------------
export type ReceiptOrder = KitchenOrder & {
  /** The customer's language: the receipt (= a restaurant's invoice) is drawn in it (Step 13.6). */
  lang: "en" | "ar" | "fr";
  paymentMethod: "cod" | "whish";
  shop: { name: string; address: string | null; phone: string | null; lbpRate: number | null };
  priced: { name: string; option: string | null; quantity: number; extras: string[]; total: number; free: boolean }[];
  /** The loyalty reward (a discount already in the total). */
  reward: { label: string; amount: number } | null;
  subtotal: number;
  deliveryFee: number;
  /** Items-only Whish: the delivery is the company's business — no delivery line in the back office. */
  courier: boolean;
  courierFee: number | null;
  extraFees: { label: string; amount: number }[];
  total: number;
  tva: { rate: number; included: boolean; amount: number; number: string | null } | null;
  /** The shop's own discount (a reward has its own line). */
  shopDiscount: number;
  /** An exchange order: the order it replaced (its discount is the exchange credit). */
  exchangeOf: string | null;
  /** Exchange orders: the FULL credit and the exchange delivery fee as typed (the database keeps the credit partly
   *  inside the delivery fee: discount ≤ items). Shown as "Exchange credit −$19" + "Exchange delivery $3". */
  exchangeCredit: number | null;
  exchangeFee: number | null;
  /** "No refund allowed": the difference the customer lost (kept by the shop). */
  exchangeKept: number | null;
  /** Money still owed back to the customer, and what was already refunded (on Whish). */
  refundOwed: number | null;
  refunded: number;
  /** An exchange's refund waiting for the exchange to be picked up / delivered (then it becomes refundOwed). */
  exchangeRefund: number | null;
  /** Gift wrap or a gift message: the gift slip (no prices) can be printed. */
  gift: boolean;
  /** Counter sale paid in cash: what was handed over and the change. */
  cash: { usd: number; lbp: number; change: number; changeText: string } | null;
};

/** client: the member's session by default (RLS); the PDF render page passes the admin client after checking its signed token. */
export async function getReceiptOrder(orderId: string, client?: Awaited<ReturnType<typeof createClient>>): Promise<ReceiptOrder | null> {
  const supabase = client ?? (await createClient());
  const { data } = await supabase
    .from("orders")
    .select(
      `${KITCHEN_SELECT}, shop_id, subtotal, delivery_fee, courier_fee, extra_fees, total, tva_rate, tva_included, tva_amount, tva_number, reward_label, reward_amount, discount, cash_received, cash_received_lbp, cash_change, cash_rate, exchange_credit, exchange_fee, exchange_kept, exchange_refund, gift_wrap, gift_message, refund_owed, refunded, exchange_parent:exchange_of (display_number), customer_language, ` +
        "receipt_lines:order_items (name, option_label, quantity, unit_price, addons, removals, deal_choices, reward_free, created_at), " +
        "shops (name, address_text, call_number, whatsapp_number, lbp_on, lbp_rate, default_language)",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!data) return null;
  const o = data as unknown as Record<string, unknown>;
  const shop = (o.shops ?? {}) as Record<string, unknown>;
  const address = shop.address_text as Record<string, string> | null;
  const lines = ((o.receipt_lines ?? []) as Record<string, unknown>[]).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return {
    ...readKitchenOrder(o),
    payment: shopPaymentText({ method: String(o.method ?? "delivery"), payment: o.payment_method === "whish" ? "whish" : "cod",
      source: typeof o.source === "string" ? o.source : null, total: Number(o.total ?? 0) }),
    lang: o.customer_language === "ar" || o.customer_language === "fr" ? o.customer_language : "en",
    paymentMethod: o.payment_method === "whish" ? "whish" : "cod",
    // A counter sale without a name = "Walk-in customer".
    customer: readKitchenOrder(o).customer || (o.source === "counter" ? t.backoffice.newOrder.counter.walkIn : null),
    shop: {
      name: String(shop.name ?? ""),
      address: address ? (address[String(shop.default_language ?? "en")] || address.en || null) : null,
      phone: (shop.call_number as string | null) || (shop.whatsapp_number as string | null) || null,
      lbpRate: shop.lbp_on && shop.lbp_rate ? Number(shop.lbp_rate) : null,
    },
    priced: lines.map((l) => {
      const k = readLine(l);
      return {
        name: k.name,
        option: k.option,
        quantity: k.quantity,
        extras: [...k.deal.map((d) => `${d.step}: ${d.item}`), ...k.addons, ...k.removals.map((r) => fill(t.backoffice.restaurant.kitchen.no, { name: r }))],
        total: Math.round(Number(l.unit_price ?? 0) * k.quantity * 100) / 100,
        free: k.free,
      };
    }),
    reward: o.reward_label && Number(o.reward_amount) > 0 ? { label: String(o.reward_label), amount: Number(o.reward_amount) } : null,
    subtotal: Number(o.subtotal ?? 0),
    deliveryFee: Number(o.delivery_fee ?? 0),
    courier: o.courier_fee != null,
    courierFee: o.courier_fee == null ? null : Number(o.courier_fee),
    extraFees: ((o.extra_fees ?? []) as { label: string; amount: number | string }[]).map((x) => ({ label: x.label, amount: Number(x.amount) })),
    total: Number(o.total ?? 0),
    tva:
      o.tva_rate !== null && o.tva_rate !== undefined
        ? { rate: Number(o.tva_rate), included: o.tva_included !== false, amount: Number(o.tva_amount ?? 0), number: (o.tva_number as string | null) ?? null }
        : null,
    shopDiscount: Math.max(0, Math.round((Number(o.discount ?? 0) - Number(o.reward_amount ?? 0)) * 100) / 100),
    exchangeOf: (() => {
      const p = o.exchange_parent as { display_number?: string } | { display_number?: string }[] | null | undefined;
      const one = Array.isArray(p) ? p[0] : p;
      return one?.display_number ?? null;
    })(),
    exchangeCredit: o.exchange_credit == null ? null : Number(o.exchange_credit),
    exchangeFee: o.exchange_fee == null ? null : Number(o.exchange_fee),
    exchangeKept: o.exchange_kept == null ? null : Number(o.exchange_kept),
    refundOwed: o.refund_owed == null ? null : Number(o.refund_owed),
    refunded: Number(o.refunded ?? 0),
    exchangeRefund: o.exchange_refund == null ? null : Number(o.exchange_refund),
    gift: o.gift_wrap === true || (typeof o.gift_message === "string" && o.gift_message.trim() !== ""),
    cash: o.cash_change != null
      ? { usd: Number(o.cash_received ?? 0), lbp: Number(o.cash_received_lbp ?? 0), change: Number(o.cash_change),
          changeText: changeText(Number(o.cash_change), o.cash_rate != null ? Number(o.cash_rate) : shop.lbp_on && shop.lbp_rate ? Number(shop.lbp_rate) : null) }
      : null,
  };
}
