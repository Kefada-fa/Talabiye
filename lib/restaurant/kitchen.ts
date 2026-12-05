import "server-only";
import { createClient } from "@/lib/supabase/server";
import { t } from "@/lib/i18n";
import { paymentText } from "@/lib/checkout/payment";

/**
 * The kitchen screen's orders (Restaurant mode): new / preparing / ready,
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
};

export type KitchenOrder = {
  id: string;
  number: string; // KF-0012
  state: KitchenState;
  status: string;
  method: "delivery" | "pickup" | "dine_in";
  table: string | null;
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
  payment: string; // "Cash on delivery" / "Cash on pickup" / "Pay at your table…"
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
    day: typeof o.fulfil_date === "string" ? o.fulfil_date : null,
    time: typeof o.fulfil_time === "string" ? o.fulfil_time.slice(0, 5) : null,
    createdAt: String(o.created_at),
    readyAt: typeof o.ready_at === "string" ? o.ready_at : null,
    prep: typeof o.prep_minutes === "number" ? o.prep_minutes : null,
    notes: typeof o.notes === "string" ? o.notes : null,
    customer: customer?.name ?? null,
    address:
      o.method === "delivery"
        ? [o.area_name ?? o.city, [o.street, o.building, o.floor && `${t.backoffice.restaurant.kitchen.floor} ${o.floor}`, o.apartment].filter(Boolean).join(", ")]
            .filter(Boolean)
            .join(" · ") || null
        : null,
    extraMinutes: typeof o.area_extra_minutes === "number" && o.area_extra_minutes > 0 ? o.area_extra_minutes : null,
    payment: paymentText(String(o.method ?? "delivery"), o.payment_method === "whish" ? "whish" : "cod"),
    pin: o.lat != null && o.lng != null ? { lat: Number(o.lat), lng: Number(o.lng) } : null,
    lines: ((o.order_items ?? []) as Record<string, unknown>[]).map(readLine),
  };
}

export const KITCHEN_SELECT =
  "id, display_number, kitchen_state, status, method, table_number, fulfil_date, fulfil_time, created_at, ready_at, prep_minutes, notes, " +
  "payment_method, area_name, area_extra_minutes, city, street, building, floor, apartment, lat, lng, " +
  "customers (name), order_items (name, option_label, quantity, addons, removals, kitchen_note, deal_choices, created_at)";

/** Orders on the kitchen screen (last 2 days, oldest first). */
export async function getKitchenOrders(shopId: string): Promise<KitchenOrder[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("orders")
    .select(KITCHEN_SELECT)
    .eq("shop_id", shopId)
    .in("kitchen_state", ["new", "preparing", "ready"])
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
