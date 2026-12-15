"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { parseCart } from "@/lib/checkout/cart-input";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";
import type { CreateResult } from "@/app/dashboard/live/new/actions";

/*
 * Invoices → order → "Exchange" (members, right "exchange"). order_exchange checks the order is this member's
 * shop and every rule again (finished, exchange days, not a restaurant, pieces left, stock, prices, coverage).
 */
const E = t.backoffice.newOrder.errors;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ExchangeInput = {
  orderId: string;
  /** Pieces the customer gives back. */
  returns: { lineId: string; quantity: number; damaged: boolean }[];
  /** New items, JSON: [{productId, variantId, quantity, unitPrice, choices}] (same as a new order). */
  items: string;
  /** Optional "Exchange delivery fee" (delivery orders). */
  deliveryFee: number | null;
  /** "No refund allowed": a cheaper exchange = the customer loses the difference. */
  noRefund?: boolean;
  note: string;
};

const s = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);

export async function exchangeOrderAction(input: ExchangeInput): Promise<CreateResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !input || typeof input !== "object" || typeof input.orderId !== "string" || !UUID.test(input.orderId)) {
    return { ok: false, error: E.generic };
  }
  const cart = parseCart(input.items);
  if (!cart || cart.items.length === 0) return { ok: false, error: t.checkout.orderErrors.exchange_no_items };
  const returns = Array.isArray(input.returns)
    ? input.returns.filter((r) => typeof r?.lineId === "string" && UUID.test(r.lineId) && Number.isInteger(r.quantity) && r.quantity >= 1 && r.quantity <= 99)
    : [];
  if (returns.length === 0 || returns.length !== input.returns.length) return { ok: false, error: t.checkout.orderErrors.exchange_no_returns };
  const fee = input.deliveryFee;
  if (fee !== null && (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0 || fee > 1000)) return { ok: false, error: E.fee };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("order_exchange", {
    p_order: input.orderId,
    p_data: {
      returns: returns.map((r) => ({ line_id: r.lineId, quantity: r.quantity, damaged: r.damaged === true })),
      items: cart.items,
      delivery_fee: fee === null ? null : Math.round(fee * 100) / 100,
      no_refund: input.noRefund === true,
      note: typeof input.note === "string" ? input.note.trim().slice(0, 300) : "",
    },
  });
  if (error) {
    if (error.code === ORDER_ERROR_STATE && error.message === "exchange_problems") {
      // New items: not enough stock / a price that changed since the screen opened (place_order's lists).
      let d: Record<string, unknown> = {};
      try { d = JSON.parse(error.details ?? "{}") as Record<string, unknown>; } catch { /* none */ }
      const list = <T,>(k: string, f: (x: Record<string, unknown>) => T) => (Array.isArray(d[k]) ? (d[k] as Record<string, unknown>[]).map(f) : []);
      return {
        ok: false,
        error: d.error === "stock" ? E.stock : d.error === "prices" ? E.prices : typeof d.message === "string" ? d.message : E.generic,
        stock: list("stock_problems", (x) => ({ product: String(x.product ?? ""), option: s(x.option), available: Number(x.available ?? 0) })),
        prices: list("price_changes", (x) => ({ product: String(x.product ?? ""), option: s(x.option), oldPrice: Number(x.old_price ?? 0), newPrice: Number(x.new_price ?? 0) })),
      };
    }
    if (error.code === ORDER_ERROR_STATE) return { ok: false, error: orderErrorText(error.message, error.details) ?? E.generic };
    if (error.code === "42501") return { ok: false, error: E.generic };
    console.error("[exchange]", error.message);
    // Our own messages ("Not enough stock for …", "Please choose a district in …") are written for people.
    return { ok: false, error: /violates|syntax|invalid input|permission|function|column|relation/i.test(error.message) ? E.generic : error.message };
  }
  const r = (data ?? {}) as { order_id?: string; display_number?: string };
  return { ok: true, orderId: String(r.order_id ?? ""), number: String(r.display_number ?? "") };
}
