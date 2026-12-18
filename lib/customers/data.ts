import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isOrderSource, type OrderSource } from "@/lib/orders/sources";
import { CUSTOMERS_PAGE, rpcFilters, type CustomerFilters } from "./filters";

/*
 * Step 14.1: Customers data, with the member's OWN session (the functions check the rights: customers_view,
 * customers_contact_view…). Numbers are worked out live by the database from the orders.
 */
type Row = Record<string, unknown>;
const num = (x: unknown) => (typeof x === "number" ? x : Number(x ?? 0)) || 0;
const str = (x: unknown) => (typeof x === "string" && x !== "" ? x : null);
const sources = (x: unknown): OrderSource[] => (Array.isArray(x) ? x.filter(isOrderSource) : []);
const lang = (x: unknown): "en" | "ar" | "fr" => (x === "ar" || x === "fr" ? x : "en");

export type CustomerRow = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  area: string | null;
  lang: "en" | "ar" | "fr";
  orders: number;
  spent: number;
  lastAt: string | null;
  sources: OrderSource[];
  refusedHere: number;
  refusedElsewhere: number;
  stamps: number;
  points: number;
  ready: number;
  hasAccount: boolean;
  blocked: boolean;
};
export type LoyaltyInfo = { kind: "off" | "stamps" | "points"; perCard: number };
export type CustomerList = { total: number; rows: CustomerRow[]; contact: boolean; loyalty: LoyaltyInfo; areas: string[] };

const loyaltyOf = (x: unknown): LoyaltyInfo => {
  const l = (x ?? {}) as Row;
  return { kind: l.kind === "stamps" || l.kind === "points" ? l.kind : "off", perCard: num(l.per_card) || 0 };
};

function readRow(r: Row): CustomerRow {
  return {
    id: String(r.id), name: str(r.name), phone: str(r.phone), email: str(r.email), area: str(r.area), lang: lang(r.lang),
    orders: num(r.orders), spent: num(r.spent), lastAt: str(r.last_at), sources: sources(r.sources),
    refusedHere: num(r.refused_here), refusedElsewhere: num(r.refused_elsewhere),
    stamps: num(r.stamps), points: num(r.points), ready: num(r.ready), hasAccount: r.has_account === true,
    blocked: r.blocked === true,
  };
}

export async function findCustomers(shopId: string, f: CustomerFilters): Promise<CustomerList | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customers_find", {
    p_shop: shopId, p_q: f.q || null, p_filters: rpcFilters(f), p_sort: f.sort, p_offset: 0, p_limit: Math.min(CUSTOMERS_PAGE * f.pages, 2000),
  });
  if (error) {
    console.error("[customers]", error.message);
    return null;
  }
  const d = (data ?? {}) as Row;
  return {
    total: num(d.total),
    rows: Array.isArray(d.rows) ? (d.rows as Row[]).map(readRow) : [],
    contact: d.contact === true,
    loyalty: loyaltyOf(d.loyalty),
    areas: Array.isArray(d.areas) ? (d.areas as unknown[]).filter((a): a is string => typeof a === "string") : [],
  };
}

export type CustomerOrder = {
  id: string;
  kind: "order" | "bill";
  number: string;
  createdAt: string;
  status: string;
  stage: string | null;
  source: OrderSource | null;
  method: string;
  total: number;
  counted: boolean;
  invoiceToken: string | null;
  exchangeOf: string | null;
};
export type CustomerAddress = Record<"governorate" | "district" | "city" | "neighbourhood" | "area_name" | "street" | "building" | "floor" | "apartment" | "details" | "landmark", string | null> & { lastAt: string };
export type CustomerDetail = {
  id: string;
  /** The customer's shop: the page shows it only while this shop is the one picked in the switcher. */
  shopId: string;
  contact: boolean;
  name: string | null;
  lang: "en" | "ar" | "fr";
  phone: string | null;
  phones: string[];
  email: string | null;
  accountId: string | null;
  orders: number;
  spent: number;
  average: number | null;
  firstAt: string | null;
  lastAt: string | null;
  sources: OrderSource[];
  refusedHere: number;
  refusedElsewhere: number;
  loyalty: LoyaltyInfo & { stamps: number; points: number; ready: number };
  note: string | null;
  noteAt: string | null;
  noteBy: string | null;
  addresses: CustomerAddress[];
  orderList: CustomerOrder[];
  history: { at: string; text: string; who: string }[];
};

export async function getCustomer(personId: string): Promise<CustomerDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_view", { p_person: personId });
  if (error || !data) {
    if (error && error.code !== "42501") console.error("[customer]", error.message);
    return null;
  }
  const d = data as Row;
  const l = (d.loyalty ?? {}) as Row;
  return {
    id: String(d.id), shopId: String(d.shop_id), contact: d.contact === true, name: str(d.name), lang: lang(d.lang), phone: str(d.phone),
    phones: Array.isArray(d.phones) ? (d.phones as unknown[]).filter((p): p is string => typeof p === "string") : [],
    email: str(d.email), accountId: str(d.account_id), orders: num(d.orders), spent: num(d.spent),
    average: d.average == null ? null : num(d.average), firstAt: str(d.first_at), lastAt: str(d.last_at), sources: sources(d.sources),
    refusedHere: num(d.refused_here), refusedElsewhere: num(d.refused_elsewhere),
    loyalty: { ...loyaltyOf(l), stamps: num(l.stamps), points: num(l.points), ready: num(l.ready) },
    note: str(d.note), noteAt: str(d.note_at), noteBy: str(d.note_by),
    addresses: Array.isArray(d.addresses) ? (d.addresses as Row[]).map((a) => ({
      governorate: str(a.governorate), district: str(a.district), city: str(a.city), neighbourhood: str(a.neighbourhood),
      area_name: str(a.area_name), street: str(a.street), building: str(a.building), floor: str(a.floor),
      apartment: str(a.apartment), details: str(a.details), landmark: str(a.landmark), lastAt: String(a.last_at ?? ""),
    })) : [],
    orderList: Array.isArray(d.order_list) ? (d.order_list as Row[]).map((o) => ({
      id: String(o.id), kind: o.kind === "bill" ? "bill" : "order", number: String(o.number ?? ""), createdAt: String(o.created_at ?? ""),
      status: String(o.status ?? ""), stage: str(o.stage), source: isOrderSource(o.source) ? o.source : null, method: String(o.method ?? ""),
      total: num(o.total), counted: o.counted === true, invoiceToken: str(o.invoice_token), exchangeOf: str(o.exchange_of),
    })) : [],
    history: Array.isArray(d.history) ? (d.history as Row[]).map((h) => ({ at: String(h.at), text: String(h.text), who: String(h.who) })) : [],
  };
}

/** The customer page of an order's customer (null = none / no right). */
export async function customerOfOrder(orderId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("customer_of_order", { p_order: orderId });
  return typeof data === "string" ? data : null;
}

export type CustomerRecord = { id: string; head: boolean; phone: string | null; email: string | null };
export type CustomerSuggestion = { id: string; name: string | null; phone: string | null; email: string | null; reason: "phone" | "name"; orders: number; lastAt: string | null; canLink: boolean };

/** Step 14.2: the group's phone / email records + "Maybe the same person". */
export async function getCustomerLinks(personId: string): Promise<{ records: CustomerRecord[]; suggestions: CustomerSuggestion[] }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_links", { p_person: personId });
  if (error || !data) return { records: [], suggestions: [] };
  const d = data as Row;
  return {
    records: Array.isArray(d.records) ? (d.records as Row[]).map((r) => ({ id: String(r.id), head: r.head === true, phone: str(r.phone), email: str(r.email) })) : [],
    suggestions: Array.isArray(d.suggestions) ? (d.suggestions as Row[]).map((r) => ({
      id: String(r.id), name: str(r.name), phone: str(r.phone), email: str(r.email), reason: r.reason === "phone" ? "phone" : "name",
      orders: num(r.orders), lastAt: str(r.last_at), canLink: r.can_link !== false,
    })) : [],
  };
}

export type ExportRow = CustomerRow & { firstAt: string | null; phones: string[]; note: string | null };

/** Step 14.2: the list for the CSV (right customers_export; writes the "Exported N customers" line). */
export async function exportCustomers(shopId: string, f: CustomerFilters): Promise<{ rows: ExportRow[]; contact: boolean; loyalty: LoyaltyInfo } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customers_export", { p_shop: shopId, p_q: f.q || null, p_filters: rpcFilters(f), p_sort: f.sort });
  if (error) {
    console.error("[customers export]", error.message);
    return null;
  }
  const d = (data ?? {}) as Row;
  return {
    contact: d.contact === true,
    loyalty: loyaltyOf(d.loyalty),
    rows: Array.isArray(d.rows) ? (d.rows as Row[]).map((r) => ({
      ...readRow(r), firstAt: str(r.first_at), note: str(r.note),
      phones: Array.isArray(r.phones) ? (r.phones as unknown[]).filter((p): p is string => typeof p === "string") : [],
    })) : [],
  };
}

export async function getExports(shopId: string): Promise<{ at: string; text: string; who: string }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customers_exports", { p_shop: shopId });
  if (error || !Array.isArray(data)) return [];
  return (data as Row[]).map((h) => ({ at: String(h.at), text: String(h.text), who: String(h.who) }));
}

export type CustomerBlock = { reason: string; at: string; by: string | null };

/** Step 14.3: the block (if any) + times refused at this shop. */
export async function getCustomerStatus(personId: string): Promise<{ blocked: CustomerBlock | null; refusedHere: number }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_status", { p_person: personId });
  if (error || !data) return { blocked: null, refusedHere: 0 };
  const d = data as Row;
  const b = d.blocked && typeof d.blocked === "object" ? (d.blocked as Row) : null;
  return {
    blocked: b ? { reason: String(b.reason ?? ""), at: String(b.at ?? ""), by: str(b.by) } : null,
    refusedHere: num(d.refused_here),
  };
}

/** Step 14.4: what the customer asked to hear about ("Waiting for: …"; empty while the setting is off). */
export async function getCustomerWaits(personId: string): Promise<{ name: string; option: string | null; at: string; back: boolean }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_waits", { p_person: personId });
  if (error || !Array.isArray(data)) return [];
  return (data as Row[]).map((w) => ({ name: String(w.name ?? ""), option: str(w.option), at: String(w.at), back: w.back === true }));
}
