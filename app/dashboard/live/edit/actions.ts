"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { parseCart } from "@/lib/checkout/cart-input";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";
import type { CreateResult } from "@/app/dashboard/live/new/actions";

/*
 * Live → order → "Edit order" (members). order_edit checks the order is this member's shop, the rights
 * (edit_order, give_discount, change_delivery_fee) and every rule again (stock first, prices, coverage).
 */
const E = t.backoffice.newOrder.errors;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type EditOrderInput = {
  orderId: string;
  /** Delivery orders: the address (null = pickup, unchanged). */
  address: {
    areaId: string | null; governorate: string; district: string; city: string; neighbourhood: string;
    street: string; building: string; floor: string; apartment: string; details: string;
  } | null;
  notes: string;
  /** Why (optional), kept in the history line. */
  note: string;
  discount: number;
  deliveryFee: number | null; // typed by an owner; null = kept, or the list's fee for a new place
  /** Lines that stay: their order line + the quantity. */
  kept: { lineId: string; quantity: number }[];
  /** New lines, JSON: [{productId, variantId, quantity, unitPrice, choices}] (same as a new order). */
  added: string;
};

export type EditResult = CreateResult;

const money = (x: number | null) => (x === null ? null : Number.isFinite(x) && x >= 0 && x <= 100000 ? Math.round(x * 100) / 100 : NaN);
const s = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
const txt = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function editOrderAction(input: EditOrderInput): Promise<EditResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !input || typeof input !== "object" || typeof input.orderId !== "string" || !UUID.test(input.orderId)) {
    return { ok: false, error: E.generic };
  }
  const added = input.added === "[]" ? { items: [] } : parseCart(input.added);
  if (!added || !Array.isArray(input.kept)) return { ok: false, error: E.items };
  const kept = input.kept.filter((k) => typeof k?.lineId === "string" && UUID.test(k.lineId) && Number.isInteger(k.quantity) && k.quantity >= 1 && k.quantity <= 99);
  if (kept.length !== input.kept.length) return { ok: false, error: E.items };
  if (kept.length + added.items.length === 0) return { ok: false, error: E.items };
  const discount = money(input.discount);
  const fee = money(input.deliveryFee);
  if (discount === null || Number.isNaN(discount) || Number.isNaN(fee)) return { ok: false, error: E.fee };
  const a = input.address;

  const supabase = await createClient();
  const { error } = await supabase.rpc("order_edit", {
    p_order: input.orderId,
    p_data: {
      items: [...kept.map((k) => ({ line_id: k.lineId, quantity: k.quantity })), ...added.items],
      address: a
        ? {
            area_id: a.areaId && UUID.test(a.areaId) ? a.areaId : null,
            governorate: txt(a.governorate, 60) || null, district: txt(a.district, 60) || null, city: txt(a.city, 100) || null,
            neighbourhood: txt(a.neighbourhood, 100) || null, street: txt(a.street, 200) || null, building: txt(a.building, 60) || null,
            floor: txt(a.floor, 30) || null, apartment: txt(a.apartment, 30) || null, details: txt(a.details, 500) || null,
          }
        : null,
      notes: txt(input.notes, 2000),
      note: txt(input.note, 300),
      discount,
      delivery_fee: fee,
    },
  });
  if (error) {
    if (error.code === ORDER_ERROR_STATE && error.message === "edit_problems") {
      // New lines: not enough stock / a price that changed since the screen opened.
      let d: Record<string, unknown> = {};
      try { d = JSON.parse(error.details ?? "{}") as Record<string, unknown>; } catch { /* none */ }
      const list = <T,>(k: string, f: (x: Record<string, unknown>) => T) => (Array.isArray(d[k]) ? (d[k] as Record<string, unknown>[]).map(f) : []);
      return {
        ok: false,
        error: d.error === "stock" ? E.stock : E.prices,
        stock: list("stock_problems", (x) => ({ product: String(x.product ?? ""), option: s(x.option), available: Number(x.available ?? 0) })),
        prices: list("price_changes", (x) => ({ product: String(x.product ?? ""), option: s(x.option), oldPrice: Number(x.old_price ?? 0), newPrice: Number(x.new_price ?? 0) })),
      };
    }
    if (error.code === ORDER_ERROR_STATE) return { ok: false, error: orderErrorText(error.message, error.details) ?? E.generic };
    if (error.code === "42501") return { ok: false, error: E.generic };
    console.error("[edit order]", error.message);
    // Our own messages ("Not enough stock for …", "Please choose a district in …") are written for people.
    return { ok: false, error: /violates|syntax|invalid input|permission|function|column|relation/i.test(error.message) ? E.generic : error.message };
  }
  // order_edit saves or raises: no other answer.
  return { ok: true, orderId: input.orderId, number: "" };
}
