"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { parseCart } from "@/lib/checkout/cart-input";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";
import { cleanEmail } from "@/lib/account/email";
import { PICKABLE_SOURCES } from "@/lib/orders/sources";
import { isPaymentMethod } from "@/lib/checkout/payment";
import { readAmount } from "@/lib/orders/counter";
import { kickOutbox } from "@/lib/notifications/outbox";

/*
 * "+ New order" (members). The shop comes from the dashboard context, never from the browser; order_create checks
 * the rights again (create_order, give_discount, change_delivery_fee) and every rule (place_order in shop mode).
 */
const E = t.backoffice.newOrder.errors;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LookupAddress = {
  areaId: string | null; areaName: string | null; governorate: string | null; district: string | null; city: string | null;
  neighbourhood: string | null; street: string | null; details: string | null; building: string | null; floor: string | null;
  apartment: string | null; landmark: string | null; lat: number | null; lng: number | null;
};
export type Lookup = { phoneOk: boolean; known: boolean; name: string | null; email: string | null; orders: number; refused: number; addresses: LookupAddress[];
  /** Step 14.3: blocked (the shop can still enter the order) + the customer's page. */
  blocked: string | null; person: string | null };

const s = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** What the shop already knows about this phone (its own orders only). */
export async function lookupPhoneAction(phone: string): Promise<Lookup | null> {
  if (typeof phone !== "string" || phone.length > 30) return null;
  const ctx = await getDashboardContext();
  if (!ctx.current) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_lookup", { p_shop: ctx.current.id, p_phone: phone });
  if (error || !data) {
    if (error) console.error("[new order] lookup:", error.message);
    return null;
  }
  const d = data as Record<string, unknown>;
  return {
    phoneOk: d.phone_ok === true,
    known: d.known === true,
    name: s(d.name),
    email: s(d.email),
    orders: Number(d.orders ?? 0),
    refused: Number(d.refused ?? 0),
    blocked: d.blocked && typeof d.blocked === "object" ? s((d.blocked as Record<string, unknown>).reason) ?? "—" : null,
    person: s(d.person),
    addresses: (Array.isArray(d.addresses) ? (d.addresses as Record<string, unknown>[]) : []).map((a) => ({
      areaId: s(a.area_id), areaName: s(a.area_name), governorate: s(a.governorate), district: s(a.district), city: s(a.city),
      neighbourhood: s(a.neighbourhood), street: s(a.street), details: s(a.details), building: s(a.building), floor: s(a.floor),
      apartment: s(a.apartment), landmark: s(a.landmark), lat: n(a.lat), lng: n(a.lng),
    })),
  };
}

export type NewOrderInput = {
  method: "delivery" | "pickup";
  source: string;
  counter: boolean; // "Customer is here — pay now" (pickup, paid now)
  receivedUsd: string;
  receivedLbp: string;
  name: string;
  phone: string;
  email: string;
  areaId: string | null;
  governorate: string;
  district: string;
  city: string;
  neighbourhood: string;
  street: string;
  building: string;
  floor: string;
  apartment: string;
  details: string;
  notes: string;
  payment: string;
  discount: number | null;
  deliveryFee: number | null;
  markup: number | null; // a confirmed new total above the order: added to the item prices (owners)
  items: string; // JSON: [{productId, variantId, quantity, unitPrice, choices}]
};
/** Dine in: a staff round on the table's bill (table_add_items opens the bill when the table is free). */
export async function tableRoundAction(tableId: string, items: string): Promise<CreateResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || typeof tableId !== "string" || !UUID.test(tableId)) return { ok: false, error: E.generic };
  const cart = parseCart(items);
  if (!cart) return { ok: false, error: E.items };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("table_add_items", { p_table: tableId, p_order: null, p_items: cart.items });
  if (error) {
    if (error.code === ORDER_ERROR_STATE) return { ok: false, error: orderErrorText(error.message, error.details) ?? E.generic };
    console.error("[new order] table round:", error.message);
    // Stock / price messages from place_order are written for people.
    return { ok: false, error: /violates|syntax|invalid input|permission|function|column|relation/i.test(error.message) ? E.generic : error.message };
  }
  const d = (data ?? {}) as Record<string, unknown>;
  return { ok: true, orderId: String(d.order_id ?? ""), number: "" };
}

export type StockProblem = { product: string; option: string | null; available: number };
export type PriceChange = { product: string; option: string | null; oldPrice: number; newPrice: number };
export type CreateResult =
  | { ok: true; orderId: string; number: string }
  | { ok: false; error: string; stock?: StockProblem[]; prices?: PriceChange[] };

const money = (x: number | null) => (x === null ? null : Number.isFinite(x) && x >= 0 && x <= 100000 ? Math.round(x * 100) / 100 : NaN);

export async function createOrderAction(input: NewOrderInput): Promise<CreateResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !input || typeof input !== "object") return { ok: false, error: E.generic };
  const cart = parseCart(input.items);
  if (!cart) return { ok: false, error: E.items };
  if (input.method !== "delivery" && input.method !== "pickup") return { ok: false, error: E.generic };
  const counter = input.counter === true;
  if (counter && input.method !== "pickup") return { ok: false, error: E.generic };
  if (!counter && !(PICKABLE_SOURCES as readonly string[]).includes(input.source)) return { ok: false, error: E.source };
  const received = (v: unknown) => {
    const n = typeof v === "string" ? readAmount(v) : null;
    return n === null ? null : Number.isFinite(n) && n >= 0 ? n : NaN;
  };
  const recUsd = received(input.receivedUsd);
  const recLbp = received(input.receivedLbp);
  if (Number.isNaN(recUsd) || Number.isNaN(recLbp)) return { ok: false, error: E.fee };
  if (!isPaymentMethod(input.payment)) return { ok: false, error: E.generic };
  const email = (input.email ?? "").trim();
  if (email && !cleanEmail(email)) return { ok: false, error: E.email };
  const discount = money(input.discount);
  const fee = money(input.deliveryFee);
  const markup = money(input.markup ?? null);
  if (Number.isNaN(discount) || Number.isNaN(fee) || Number.isNaN(markup)) return { ok: false, error: E.fee };
  if (markup && discount) return { ok: false, error: E.generic };
  const txt = (v: string, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("order_create", {
    p_shop: ctx.current.id,
    p_order: {
      method: input.method,
      source: counter ? null : input.source,
      counter,
      received_usd: counter ? recUsd : null,
      received_lbp: counter ? recLbp : null,
      name: txt(input.name, 100),
      phone: txt(input.phone, 30),
      email: email || null,
      area_id: input.areaId && UUID.test(input.areaId) ? input.areaId : null,
      governorate: txt(input.governorate, 60) || null,
      district: txt(input.district, 60) || null,
      city: txt(input.city, 100) || null,
      neighbourhood: txt(input.neighbourhood, 100) || null,
      street: txt(input.street, 200) || null,
      building: txt(input.building, 60) || null,
      floor: txt(input.floor, 30) || null,
      apartment: txt(input.apartment, 30) || null,
      details: txt(input.details, 500) || null,
      notes: txt(input.notes, 2000) || null,
      payment: input.payment,
      discount: discount && discount > 0 ? discount : null,
      delivery_fee: input.method === "delivery" ? fee : null,
      markup: markup && markup > 0 ? markup : null,
      items: cart.items,
    },
  });
  if (error) {
    if (error.code === ORDER_ERROR_STATE) return { ok: false, error: orderErrorText(error.message, error.details) ?? E.generic };
    if (error.code === "42501") return { ok: false, error: E.generic };
    console.error("[new order]", error.message);
    // Our own messages ("Please choose a district in Beirut", "Sorry, … does not deliver to …") are written for people.
    return { ok: false, error: /violates|syntax|invalid input|permission|function|column|relation/i.test(error.message) ? E.generic : error.message };
  }
  const d = data as Record<string, unknown>;
  if (d.ok === true) {
    kickOutbox(true); // an order with an email: its invoice email goes now
    return { ok: true, orderId: String(d.order_id), number: String(d.display_number ?? "") };
  }
  const list = <T,>(k: string, f: (x: Record<string, unknown>) => T) => (Array.isArray(d[k]) ? (d[k] as Record<string, unknown>[]).map(f) : []);
  return {
    ok: false,
    error: d.error === "stock" ? E.stock : E.prices,
    stock: list("stock_problems", (x) => ({ product: String(x.product ?? ""), option: s(x.option), available: Number(x.available ?? 0) })),
    prices: list("price_changes", (x) => ({ product: String(x.product ?? ""), option: s(x.option), oldPrice: Number(x.old_price ?? 0), newPrice: Number(x.new_price ?? 0) })),
  };
}
