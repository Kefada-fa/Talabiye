import "server-only";
import { createClient } from "@/lib/supabase/server";
import { t } from "@/lib/i18n";
import { getReceiptOrder, type ReceiptOrder } from "@/lib/restaurant/kitchen";
import { beirutDayStart, DONE_STAGES, isDeliveryBy, isStage, type DeliveryBy, type Method, type Stage } from "./stages";

/*
 * Live → Orders: the board's cards and one order's side panel. Read with
 * the member's OWN session (RLS: only their shop). Order lines are never
 * read with `select *` (costs are owners-only).
 */

export type LiveCard = {
  id: string;
  number: string;
  createdAt: string;
  stage: Stage;
  stageAt: string;
  status: "unconfirmed" | "pending" | "paid" | "cancelled" | "refused";
  method: Method;
  payment: "cod" | "whish";
  total: number;
  day: string | null;
  time: string | null;
  /** A restaurant order (it has a kitchen state). */
  kitchen: boolean;
  name: string | null;
  area: string | null;
  /** Refusals of this phone at OTHER shops (older than 24 h). */
  refused: number;
};

export type LiveBoard = { at: string; orders: LiveCard[] };

export type LiveNeeds = { orders: number; rounds: number; bills: number; waiters: number; total: number; tab: "orders" | "tables" | null };

export const NO_NEEDS: LiveNeeds = { orders: 0, rounds: 0, bills: 0, waiters: 0, total: 0, tab: null };

const CARD_SELECT =
  "id, display_number, created_at, stage, stage_at, status, method, payment_method, total, fulfil_date, fulfil_time, kitchen_state, " +
  "area_name, governorate, city, customers (name)";

const OPEN_STAGES = ["new", "confirmed", "preparing", "ready", "in_transit", "out_for_delivery"];

function readCard(o: Record<string, unknown>): LiveCard | null {
  if (!isStage(o.stage)) return null;
  const customer = o.customers as { name?: string } | null;
  return {
    id: String(o.id),
    number: String(o.display_number ?? ""),
    createdAt: String(o.created_at),
    stage: o.stage,
    stageAt: String(o.stage_at ?? o.created_at),
    status: o.status as LiveCard["status"],
    method: (o.method as Method) ?? "delivery",
    payment: o.payment_method === "whish" ? "whish" : "cod",
    total: Number(o.total ?? 0),
    day: typeof o.fulfil_date === "string" ? o.fulfil_date : null,
    time: typeof o.fulfil_time === "string" ? o.fulfil_time.slice(0, 5) : null,
    kitchen: o.kitchen_state !== null && o.kitchen_state !== undefined,
    name: customer?.name ?? null,
    area: o.method === "delivery" ? ((o.area_name ?? o.city ?? o.governorate) as string | null) ?? null : null,
    refused: 0,
  };
}

/**
 * Delivery / pickup orders on the board (never table rounds): every open
 * one plus those finished today (Beirut). Oldest first.
 */
export async function getLiveBoard(shopId: string): Promise<LiveBoard | null> {
  const supabase = await createClient();
  const today = beirutDayStart(Date.now()).toISOString();
  const { data, error } = await supabase
    .from("orders")
    .select(CARD_SELECT)
    .eq("shop_id", shopId)
    .is("table_bill_id", null)
    .not("stage", "is", null)
    .or(`stage.in.(${OPEN_STAGES.join(",")}),stage_at.gte.${today}`)
    .order("created_at", { ascending: true })
    .limit(300);
  if (error) {
    console.error("[live]", error.message);
    return null;
  }
  const orders = ((data ?? []) as unknown as Record<string, unknown>[]).map(readCard).filter((c): c is LiveCard => c !== null);
  const open = orders.filter((o) => !DONE_STAGES.includes(o.stage) && o.method !== "dine_in");
  if (open.length > 0) {
    const { data: risk } = await supabase.rpc("orders_risk", { p_shop_id: shopId, p_ids: open.map((o) => o.id) });
    const byId = new Map(((risk ?? []) as { order_id: string; refused: number }[]).map((r) => [r.order_id, Number(r.refused) || 0]));
    for (const o of orders) o.refused = byId.get(o.id) ?? 0;
  }
  return { at: new Date().toISOString(), orders };
}

/** The "needs you" counts (Live badge) — zeros when not allowed / not set up yet. */
export async function getLiveNeeds(shopId: string): Promise<LiveNeeds> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("live_needs", { p_shop_id: shopId });
  if (error || !data) return NO_NEEDS;
  const d = data as Record<string, unknown>;
  const n = (k: string) => Math.max(0, Number(d[k]) || 0);
  return {
    orders: n("orders"),
    rounds: n("rounds"),
    bills: n("bills"),
    waiters: n("waiters"),
    total: n("total"),
    tab: d.tab === "orders" || d.tab === "tables" ? d.tab : null,
  };
}

/** Who delivers + the kitchen switches (board columns and buttons). */
export async function getLiveSetup(shopId: string): Promise<{ by: DeliveryBy }> {
  const supabase = await createClient();
  const { data } = await supabase.from("shops").select("delivery_by").eq("id", shopId).maybeSingle();
  return { by: isDeliveryBy(data?.delivery_by) ? data.delivery_by : "company" };
}

export type LiveDetail = ReceiptOrder & {
  stage: Stage | null;
  statusValue: LiveCard["status"];
  paymentMethod: "cod" | "whish";
  kitchen: boolean;
  phone: string | null;
  fullAddress: string[];
  refused: number;
};

/** One order for the side panel (RLS: only the member's shops). */
export async function getLiveDetail(orderId: string): Promise<LiveDetail | null> {
  const supabase = await createClient();
  const [receipt, extra] = await Promise.all([
    getReceiptOrder(orderId),
    supabase
      .from("orders")
      .select("id, shop_id, stage, status, payment_method, kitchen_state, governorate, district, city, neighbourhood, street, details, landmark, building, floor, apartment, area_name, method, customers (phone)")
      .eq("id", orderId)
      .maybeSingle(),
  ]);
  const o = extra.data as Record<string, unknown> | null;
  if (!receipt || !o) return null;
  const customer = o.customers as { phone?: string } | null;
  const fullAddress =
    o.method === "delivery"
      ? [
          [o.area_name, o.city, o.district !== o.city ? o.district : null, o.governorate].filter(Boolean).join(", "),
          [o.neighbourhood, o.street].filter(Boolean).join(", "),
          [o.building, o.floor && `${t.backoffice.restaurant.kitchen.floor} ${o.floor}`, o.apartment].filter(Boolean).join(", "),
          o.details,
          o.landmark,
        ].filter((x): x is string => typeof x === "string" && x.trim() !== "")
      : [];
  let refused = 0;
  if (o.method !== "dine_in" && !DONE_STAGES.includes(o.stage as Stage)) {
    const { data: risk } = await supabase.rpc("orders_risk", { p_shop_id: o.shop_id, p_ids: [orderId] });
    refused = Number(((risk ?? []) as { refused: number }[])[0]?.refused) || 0;
  }
  return {
    ...receipt,
    stage: isStage(o.stage) ? o.stage : null,
    statusValue: o.status as LiveCard["status"],
    paymentMethod: o.payment_method === "whish" ? "whish" : "cod",
    kitchen: o.kitchen_state !== null && o.kitchen_state !== undefined,
    phone: customer?.phone ?? null,
    fullAddress,
    refused,
  };
}
