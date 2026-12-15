import "server-only";
import { createClient } from "@/lib/supabase/server";
import { balanceLine, balanceTotals, NO_COMPANY, type BalanceLine } from "./balances";

export { NO_COMPANY };

/*
 * Delivery balances (Step 11 B3): what each delivery company still owes the
 * shop, and the collections already made. Read with the member's OWN session
 * (RLS: only their shops). The money rules are in ./balances.ts (= SQL).
 */

export type BalanceRow = BalanceLine & {
  id: string;
  number: string;
  orderNumber: number;
  name: string | null;
  area: string | null;
  tracking: string | null;
  /** When it was delivered / came back. */
  at: string;
  status: string;
  /** The company's price list had no fee for it ("check fee"). */
  check: boolean;
};

export type CompanyBalance = {
  key: string; // company id or NO_COMPANY
  companyId: string | null;
  name: string | null;
  due: number;
  delivered: number;
  returned: number;
  oldest: string | null;
};

const OPEN_SELECT =
  "id, display_number, order_number, stage, stage_at, returned_at, status, total, deposit_status, deposit_amount, company_fee, " +
  "payment_method, whish_items_only, courier_fee, paid_amount, " +
  "company_return_fee, company_fee_check, company_id, tracking_number, area_name, city, governorate, delivery_companies (name), customers (name)";

function readRow(o: Record<string, unknown>): BalanceRow | null {
  const line = balanceLine({
    stage: (o.stage as string | null) ?? null,
    status: String(o.status),
    total: Number(o.total ?? 0),
    deposit: { status: String(o.deposit_status ?? "none"), amount: Number(o.deposit_amount ?? 0) },
    companyFee: o.company_fee == null ? null : Number(o.company_fee),
    returnFee: o.company_return_fee == null ? null : Number(o.company_return_fee),
    itemsOnlyWhish: o.payment_method === "whish" && o.whish_items_only === true,
    courierFee: o.courier_fee == null ? null : Number(o.courier_fee),
    paidBefore: o.paid_amount == null ? null : Number(o.paid_amount),
  });
  if (!line) return null;
  return {
    ...line,
    id: String(o.id),
    number: String(o.display_number ?? ""),
    orderNumber: Number(o.order_number ?? 0),
    name: (o.customers as { name?: string } | null)?.name ?? null,
    area: ((o.area_name ?? o.city ?? o.governorate) as string | null) ?? null,
    tracking: (o.tracking_number as string | null) ?? null,
    at: String((line.kind === "returned" ? o.returned_at : null) ?? o.stage_at),
    status: String(o.status),
    check: o.company_fee_check === true && line.kind !== "returned",
  };
}

async function openRows(shopId: string, companyKey?: string) {
  const supabase = await createClient();
  let q = supabase
    .from("orders")
    .select(OPEN_SELECT)
    .eq("shop_id", shopId)
    .eq("balance_open", true)
    .in("stage", ["delivered", "returned"]);
  if (companyKey === NO_COMPANY) q = q.is("company_id", null);
  else if (companyKey) q = q.eq("company_id", companyKey);
  const { data, error } = await q.order("stage_at", { ascending: true }).limit(500);
  if (error) console.error("[balances]", error.message);
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((o) => ({ o, row: readRow(o) }));
}

/** One card per company with something to settle (most due first). */
export async function getBalances(shopId: string): Promise<CompanyBalance[]> {
  const m = new Map<string, CompanyBalance & { lines: BalanceLine[] }>();
  for (const { o, row } of await openRows(shopId)) {
    if (!row) continue;
    const companyId = (o.company_id as string | null) ?? null;
    const key = companyId ?? NO_COMPANY;
    if (!m.has(key)) {
      m.set(key, {
        key, companyId, name: (o.delivery_companies as { name?: string } | null)?.name ?? null,
        due: 0, delivered: 0, returned: 0, oldest: null, lines: [],
      });
    }
    const b = m.get(key)!;
    b.lines.push(row);
    if (row.kind === "delivered") b.delivered += 1;
    else b.returned += 1;
    if (!b.oldest || row.at < b.oldest) b.oldest = row.at;
  }
  return [...m.values()]
    .map(({ lines, ...b }) => ({ ...b, due: balanceTotals(lines).due }))
    .sort((a, b) => b.due - a.due);
}

/**
 * Delivery balances exist for this shop: it has a delivery company in use, or an old one that still has
 * an open balance or past collections. Own-drivers-only and pickup-only shops never see them.
 */
export async function balancesAvailable(shopId: string): Promise<boolean> {
  const supabase = await createClient();
  const [companies, open, collected] = await Promise.all([
    supabase.from("delivery_companies").select("id").eq("shop_id", shopId).eq("active", true).limit(1),
    supabase.from("orders").select("id").eq("shop_id", shopId).eq("balance_open", true).limit(1),
    supabase.from("company_collections").select("id").eq("shop_id", shopId).limit(1),
  ]);
  return [companies, open, collected].some((r) => (r.data ?? []).length > 0);
}

/** The banner on the Orders tab: how much is due, and how many parcels. */
export async function getBalanceBanner(shopId: string): Promise<{ due: number; count: number }> {
  const list = await getBalances(shopId);
  return {
    due: Math.round(list.reduce((a, b) => a + b.due * 100, 0)) / 100,
    count: list.reduce((a, b) => a + b.delivered + b.returned, 0),
  };
}

export type CompanyPage = {
  key: string;
  companyId: string | null;
  name: string | null;
  phone: string | null;
  rows: BalanceRow[];
};

/** One company's open lines (delivered first, then returned; oldest first). Null = not this shop's company. */
export async function getCompanyBalance(shopId: string, key: string): Promise<CompanyPage | null> {
  let name: string | null = null;
  let phone: string | null = null;
  if (key !== NO_COMPANY) {
    const supabase = await createClient();
    const { data } = await supabase.from("delivery_companies").select("name, phone").eq("id", key).eq("shop_id", shopId).maybeSingle();
    if (!data) return null;
    name = data.name;
    phone = data.phone;
  }
  const rows = (await openRows(shopId, key)).map((r) => r.row).filter((r): r is BalanceRow => r !== null);
  rows.sort((a, b) => (a.kind === b.kind ? a.at.localeCompare(b.at) : a.kind === "delivered" ? -1 : 1));
  return { key, companyId: key === NO_COMPANY ? null : key, name, phone, rows };
}

export type CollectionSummary = {
  id: string;
  number: number;
  companyId: string | null;
  company: string | null;
  createdAt: string;
  by: string | null;
  count: number;
  expected: number;
  received: number;
  difference: number;
  note: string | null;
  deletedAt: string | null;
  deleteReason: string | null;
  posted: boolean;
};

const COLLECTION_SELECT =
  "id, number, company_id, company_name, created_at, created_by_label, orders_count, expected, received, difference, note, deleted_at, delete_reason, money_entry_id";

function readCollection(k: Record<string, unknown>): CollectionSummary {
  return {
    id: String(k.id),
    number: Number(k.number),
    companyId: (k.company_id as string | null) ?? null,
    company: (k.company_name as string | null) ?? null,
    createdAt: String(k.created_at),
    by: (k.created_by_label as string | null) ?? null,
    count: Number(k.orders_count ?? 0),
    expected: Number(k.expected ?? 0),
    received: Number(k.received ?? 0),
    difference: Number(k.difference ?? 0),
    note: (k.note as string | null) ?? null,
    deletedAt: (k.deleted_at as string | null) ?? null,
    deleteReason: (k.delete_reason as string | null) ?? null,
    posted: k.money_entry_id != null,
  };
}

/** Previous collections, newest first (one company, or all). */
export async function getCollections(shopId: string, companyKey?: string): Promise<CollectionSummary[]> {
  const supabase = await createClient();
  let q = supabase.from("company_collections").select(COLLECTION_SELECT).eq("shop_id", shopId);
  if (companyKey === NO_COMPANY) q = q.is("company_id", null);
  else if (companyKey) q = q.eq("company_id", companyKey);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(200);
  if (error) console.error("[collections]", error.message);
  return ((data ?? []) as Record<string, unknown>[]).map(readCollection);
}

export type CollectionLine = BalanceLine & { orderId: string; number: string; name: string | null; area: string | null; madePaid: boolean };
export type CollectionDetail = CollectionSummary & { shopName: string; lines: CollectionLine[] };

/** One collection with its lines (the amounts saved at the time). Null when not the member's. */
export async function getCollection(id: string): Promise<CollectionDetail | null> {
  const supabase = await createClient();
  const { data: k } = await supabase.from("company_collections").select(`${COLLECTION_SELECT}, shops (name)`).eq("id", id).maybeSingle();
  if (!k) return null;
  const { data: lines } = await supabase
    .from("company_collection_lines")
    .select("order_id, kind, collect, fee, due, made_paid, orders (display_number, order_number, area_name, city, governorate, customers (name))")
    .eq("collection_id", id);
  const out = ((lines ?? []) as unknown as Record<string, unknown>[]).map((l) => {
    const o = (l.orders ?? {}) as Record<string, unknown>;
    return {
      orderId: String(l.order_id),
      number: String(o.display_number ?? ""),
      orderNumber: Number(o.order_number ?? 0),
      name: (o.customers as { name?: string } | null)?.name ?? null,
      area: ((o.area_name ?? o.city ?? o.governorate) as string | null) ?? null,
      kind: l.kind === "returned" ? ("returned" as const) : ("delivered" as const),
      collect: Number(l.collect),
      fee: Number(l.fee),
      due: Number(l.due),
      madePaid: l.made_paid === true,
    };
  });
  out.sort((a, b) => (a.kind === b.kind ? a.orderNumber - b.orderNumber : a.kind === "delivered" ? -1 : 1));
  const x = k as unknown as Record<string, unknown>;
  return {
    ...readCollection(x),
    shopName: String((x.shops as { name?: string } | null)?.name ?? ""),
    lines: out.map(({ orderNumber: _n, ...l }) => (void _n, l)),
  };
}
