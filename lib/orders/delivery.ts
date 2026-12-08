import "server-only";
import { createClient } from "@/lib/supabase/server";
import { t } from "@/lib/i18n";
import { addressLines } from "./address";

/*
 * Step 11 B1: the shop's delivery companies + drivers, the hand-over sheets
 * and the orders whose cash is still with a company. Read with the member's
 * OWN session (RLS: only their shops). Order lines: quantities only.
 */

export type Partner = { id: string; name: string; phone: string | null; note: string | null; active: boolean };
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

/** What a customer still pays at the door (total − a paid deposit; 0 once paid). */
export function toCollect(o: { status?: unknown; total?: unknown; deposit_status?: unknown; deposit_amount?: unknown }): number {
  if (o.status === "paid") return 0;
  const dep = o.deposit_status === "paid" ? Number(o.deposit_amount ?? 0) : 0;
  return Math.max(0, Math.round((Number(o.total ?? 0) - dep) * 100) / 100);
}

export type CashOrder = {
  id: string;
  number: string;
  name: string | null;
  toCollect: number;
  companyId: string | null;
  company: string | null;
  tracking: string | null;
  deliveredAt: string;
};

/** Delivered orders whose cash is still with the company (any day), oldest first. */
export async function getCashWithCompanies(shopId: string): Promise<CashOrder[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("orders")
    .select("id, display_number, total, status, deposit_status, deposit_amount, stage_at, tracking_number, company_id, delivery_companies (name), customers (name)")
    .eq("shop_id", shopId)
    .eq("stage", "delivered")
    .eq("status", "pending")
    .is("table_bill_id", null)
    .order("stage_at", { ascending: true })
    .limit(300);
  if (error) {
    console.error("[cash]", error.message);
    return [];
  }
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((o) => ({
    id: String(o.id),
    number: String(o.display_number ?? ""),
    name: (o.customers as { name?: string } | null)?.name ?? null,
    toCollect: toCollect(o),
    companyId: (o.company_id as string | null) ?? null,
    company: (o.delivery_companies as { name?: string } | null)?.name ?? null,
    tracking: (o.tracking_number as string | null) ?? null,
    deliveredAt: String(o.stage_at),
  }));
}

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
  paid: boolean;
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
      "id, display_number, order_number, total, status, deposit_status, deposit_amount, tracking_number, lat, lng, " +
        "area_name, governorate, district, city, neighbourhood, street, details, landmark, building, floor, apartment, " +
        "customers (name, phone), order_items (quantity)",
    )
    .eq("handover_id", id)
    .order("order_number");
  const lines: SheetLine[] = ((rows ?? []) as unknown as Record<string, unknown>[]).map((o) => {
    const c = o.customers as { name?: string; phone?: string } | null;
    return {
      id: String(o.id),
      number: String(o.display_number ?? ""),
      name: c?.name ?? null,
      phone: c?.phone ?? null,
      address: addressLines(o, t.backoffice.restaurant.kitchen.floor),
      pin: o.lat != null && o.lng != null ? { lat: Number(o.lat), lng: Number(o.lng) } : null,
      tracking: (o.tracking_number as string | null) ?? null,
      items: ((o.order_items as { quantity?: number }[] | null) ?? []).reduce((a, i) => a + Number(i.quantity ?? 0), 0),
      toCollect: toCollect(o),
      paid: o.status === "paid",
    };
  });
  const kind = x.kind === "driver" ? "driver" : "company";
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
    total: Math.round(lines.reduce((a, l) => a + l.toCollect, 0) * 100) / 100,
  };
}
