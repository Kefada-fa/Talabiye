import "server-only";
import { createClient } from "@/lib/supabase/server";
import { t } from "@/lib/i18n";
import { addressLines } from "./address";
import { isListMode, type ReachList } from "@/lib/delivery/price-lists";

/** Where each delivery company delivers (its price list: governorates with a fee / SHOWN areas). Members (RLS). */
export async function getCompanyReach(shopId: string): Promise<Record<string, ReachList>> {
  const supabase = await createClient();
  const { data: lists } = await supabase.from("delivery_price_lists").select("id, company_id, mode").eq("shop_id", shopId).not("company_id", "is", null);
  const rows = (lists ?? []) as { id: string; company_id: string; mode: string }[];
  const ids = rows.map((l) => l.id);
  if (ids.length === 0) return {};
  const [fees, areas] = await Promise.all([
    supabase.from("delivery_price_fees").select("list_id, governorate").in("list_id", ids),
    supabase.from("shop_delivery_areas").select("id, list_id, name").in("list_id", ids).eq("visible", true),
  ]);
  const out: Record<string, ReachList> = {};
  for (const l of rows) {
    out[l.company_id] = {
      mode: isListMode(l.mode) ? l.mode : "fixed",
      govs: ((fees.data ?? []) as { list_id: string; governorate: string }[]).filter((f) => f.list_id === l.id).map((f) => f.governorate),
      areas: ((areas.data ?? []) as { id: string; list_id: string; name: Record<string, string> | null }[])
        .filter((a) => a.list_id === l.id)
        .map((a) => ({ id: a.id, names: Object.values(a.name ?? {}).filter((x): x is string => typeof x === "string" && x.trim() !== "") })),
    };
  }
  return out;
}

/*
 * Step 11 B1: the shop's delivery companies + drivers, the hand-over sheets
 * (Step 11 B3: balances live in ./balances-data.ts). Read with the member's
 * OWN session (RLS: only their shops). Order lines: quantities only.
 */

export type Partner = {
  id: string; name: string; phone: string | null; note: string | null; active: boolean;
};
export type Partners = { companies: Partner[]; drivers: Partner[] };

const readPartner = (x: Record<string, unknown>): Partner => ({
  id: String(x.id),
  name: String(x.name ?? ""),
  phone: (x.phone as string | null) ?? null,
  note: (x.note as string | null) ?? null,
  active: x.active !== false,
});

export async function getDeliveryPartners(shopId: string): Promise<Partners> {
  const supabase = await createClient();
  const [c, d] = await Promise.all([
    supabase.from("delivery_companies").select("id, name, phone, note, active").eq("shop_id", shopId).order("position"),
    supabase.from("delivery_drivers").select("id, name, phone, note, active").eq("shop_id", shopId).order("position"),
  ]);
  return {
    companies: ((c.data ?? []) as Record<string, unknown>[]).map(readPartner),
    drivers: ((d.data ?? []) as Record<string, unknown>[]).map(readPartner),
  };
}

/**
 * What a customer still pays at the door (total − a paid deposit; 0 once paid). Items-only Whish
 * orders: only the delivery fee, which the company keeps (courierKeeps). Same rule as balances.ts.
 */
export function toCollect(o: {
  status?: unknown; total?: unknown; deposit_status?: unknown; deposit_amount?: unknown;
  payment_method?: unknown; whish_items_only?: unknown; courier_fee?: unknown; paid_amount?: unknown;
}): number {
  if (courierKeeps(o)) return Math.max(0, Math.round(Number(o.courier_fee ?? 0) * 100) / 100);
  if (o.status === "paid") return 0;
  const dep = o.deposit_status === "paid" ? Number(o.deposit_amount ?? 0) : 0;
  const before = Number(o.paid_amount ?? 0); // paid before an edit raised the total
  return Math.max(0, Math.round((Number(o.total ?? 0) - dep - before) * 100) / 100);
}

/** Items-only Whish order: the company collects the delivery fee for itself. */
export const courierKeeps = (o: { payment_method?: unknown; whish_items_only?: unknown }): boolean =>
  o.payment_method === "whish" && o.whish_items_only === true;

export type HandoverSummary = { id: string; number: number; kind: "company" | "driver"; partner: string | null; createdAt: string; count: number };

/** Hand-overs of the last 60 days, newest first. */
export async function getHandovers(shopId: string): Promise<HandoverSummary[]> {
  const supabase = await createClient();
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const { data } = await supabase
    .from("order_handovers")
    .select("id, number, kind, partner_name, created_at, orders (count)")
    .eq("shop_id", shopId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((h) => ({
    id: String(h.id),
    number: Number(h.number),
    kind: h.kind === "driver" ? "driver" : "company",
    partner: (h.partner_name as string | null) ?? null,
    createdAt: String(h.created_at),
    count: Number(((h.orders as { count?: number }[] | null) ?? [])[0]?.count ?? 0),
  }));
}

export type SheetLine = {
  id: string;
  number: string;
  name: string | null;
  phone: string | null;
  address: string[];
  pin: { lat: number; lng: number } | null;
  tracking: string | null;
  items: number;
  toCollect: number;
  /** Items-only Whish: the cash is the delivery fee — "delivery fee, keep it". */
  keepIt: boolean;
  /** The company's price list had no fee for it: the customer's fee was used ("check fee"). */
  check: boolean;
  paid: boolean;
  /** Companies (Step 11 B3): the fee kept on the order + what the company owes the shop (negative = you owe). */
  fee: number;
  due: number;
};

export type HandoverSheet = {
  id: string;
  number: number;
  kind: "company" | "driver";
  partner: { name: string; phone: string | null } | null;
  createdAt: string;
  shopName: string;
  lines: SheetLine[];
  total: number;
  totalFee: number;
  totalDue: number;
};

/** One hand-over with its orders (pickup sheet / run sheet / CSV). Null when not the member's. */
export async function getHandoverSheet(id: string): Promise<HandoverSheet | null> {
  const supabase = await createClient();
  const { data: h } = await supabase
    .from("order_handovers")
    .select("id, number, kind, partner_name, created_at, company_id, driver_id, shops (name), delivery_companies (phone), delivery_drivers (phone)")
    .eq("id", id)
    .maybeSingle();
  if (!h) return null;
  const x = h as unknown as Record<string, unknown>;
  const { data: rows } = await supabase
    .from("orders")
    .select(
      "id, display_number, order_number, total, status, deposit_status, deposit_amount, tracking_number, lat, lng, company_fee, company_fee_check, " +
        "payment_method, whish_items_only, courier_fee, paid_amount, " +
        "area_name, governorate, district, city, neighbourhood, street, details, landmark, building, floor, apartment, " +
        "customers (name, phone), order_items (quantity)",
    )
    .eq("handover_id", id)
    .order("order_number");
  const kind = x.kind === "driver" ? "driver" : "company";
  const lines: SheetLine[] = ((rows ?? []) as unknown as Record<string, unknown>[]).map((o) => {
    const c = o.customers as { name?: string; phone?: string } | null;
    const collect = toCollect(o);
    const fee = kind === "company" ? Number(o.company_fee ?? 0) : 0;
    return {
      id: String(o.id),
      number: String(o.display_number ?? ""),
      name: c?.name ?? null,
      phone: c?.phone ?? null,
      address: addressLines(o, t.backoffice.restaurant.kitchen.floor),
      pin: o.lat != null && o.lng != null ? { lat: Number(o.lat), lng: Number(o.lng) } : null,
      tracking: (o.tracking_number as string | null) ?? null,
      items: ((o.order_items as { quantity?: number }[] | null) ?? []).reduce((a, i) => a + Number(i.quantity ?? 0), 0),
      toCollect: collect,
      keepIt: courierKeeps(o) && collect > 0,
      check: kind === "company" && o.company_fee_check === true,
      paid: o.status === "paid",
      fee,
      due: Math.round((collect - fee) * 100) / 100,
    };
  });
  const sum = (f: (l: SheetLine) => number) => Math.round(lines.reduce((a, l) => a + f(l) * 100, 0)) / 100;
  const phone = kind === "company"
    ? ((x.delivery_companies as { phone?: string } | null)?.phone ?? null)
    : ((x.delivery_drivers as { phone?: string } | null)?.phone ?? null);
  return {
    id: String(x.id),
    number: Number(x.number),
    kind,
    partner: x.partner_name ? { name: String(x.partner_name), phone } : null,
    createdAt: String(x.created_at),
    shopName: String((x.shops as { name?: string } | null)?.name ?? ""),
    lines,
    total: sum((l) => l.toCollect),
    totalFee: sum((l) => l.fee),
    totalDue: sum((l) => l.due),
  };
}
