"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { getKitchenOrders, type KitchenOrder } from "@/lib/restaurant/kitchen";
import { getLiveBoard, getLiveDetail, getLiveNeeds, NO_NEEDS, type LiveBoard, type LiveDetail, type LiveNeeds } from "@/lib/orders/live";
import type { BulkAction, Move } from "@/lib/orders/stages";

/*
 * Live area actions (members). The shop always comes from the server's
 * dashboard context; the database functions check membership and every
 * move again (order_stage, orders_bulk, cancel_order, kitchen_set_state).
 */
const L = t.backoffice.live;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOVES: Move[] = ["confirmed", "preparing", "ready", "in_transit", "out_for_delivery", "delivered", "picked_up", "served"];
const BULK: BulkAction[] = ["confirm", "ready", "handed", "out", "delivered"];

export type BoardResult = { ok: true; board: LiveBoard } | { ok: false; error: string };
export type KitchenResult = { ok: true; orders: KitchenOrder[] } | { ok: false; error: string };

function friendly(error: { message: string }): string {
  console.error("[live]", error.message);
  // Our own function messages are written for people.
  return /violates|syntax|invalid input|permission|not found|function|column/i.test(error.message) ? L.errors.generic : error.message;
}

async function board(): Promise<BoardResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: L.errors.generic };
  const b = await getLiveBoard(ctx.current.id);
  return b ? { ok: true, board: b } : { ok: false, error: L.errors.generic };
}

/** The Orders board asks every few seconds. */
export async function getLiveBoardAction(): Promise<BoardResult> {
  return board();
}

/** "Needs you" (Live badge + sounds). Table rounds nobody confirmed in time stop counting first. */
export async function getLiveNeedsAction(shopId?: string): Promise<LiveNeeds> {
  const ctx = await getDashboardContext();
  const id = shopId && ctx.shops.some((s) => s.id === shopId) ? shopId : ctx.current?.id;
  if (!id) return NO_NEEDS;
  try {
    await (await createClient()).rpc("table_expire_held", { p_shop: id });
  } catch {
    // no tables: nothing to expire
  }
  return getLiveNeeds(id);
}

/** One move (Confirm, Ready, Handed to…, Delivered…). `prep` = minutes, restaurant confirm only. */
export async function moveOrderAction(orderId: string, move: Move, prep?: number): Promise<BoardResult> {
  if (!UUID.test(orderId) || !MOVES.includes(move)) return { ok: false, error: L.errors.generic };
  const p = prep === undefined ? null : Number.isInteger(prep) && prep >= 1 && prep <= 600 ? prep : -1;
  if (p === -1) return { ok: false, error: L.errors.generic };
  const { error } = await (await createClient()).rpc("order_stage", { p_order_id: orderId, p_stage: move, p_prep: p });
  if (error) return { ok: false, error: friendly(error) };
  return board();
}

/** Several orders at once — all or nothing (the database refuses the whole batch on one problem). */
export async function bulkOrdersAction(ids: string[], action: BulkAction): Promise<BoardResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !Array.isArray(ids) || ids.length === 0 || ids.length > 200 || !ids.every((i) => typeof i === "string" && UUID.test(i)) || !BULK.includes(action)) {
    return { ok: false, error: L.errors.generic };
  }
  const { error } = await (await createClient()).rpc("orders_bulk", { p_shop_id: ctx.current.id, p_ids: ids, p_action: action });
  if (error) return { ok: false, error: friendly(error) };
  return board();
}

/** Cancel with a reason (unpaid orders only — the database refuses paid ones). */
export async function cancelOrderAction(orderId: string, reason: string): Promise<BoardResult> {
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!UUID.test(orderId)) return { ok: false, error: L.errors.generic };
  if (!why || why.length > 500) return { ok: false, error: L.panel.cancelNeeds };
  const { error } = await (await createClient()).rpc("cancel_order", { p_order_id: orderId, p_reason: why });
  if (error) return { ok: false, error: friendly(error) };
  return board();
}

/** The side panel's order (RLS: only the member's shops). */
export async function getOrderDetailAction(orderId: string): Promise<LiveDetail | null> {
  if (!UUID.test(orderId)) return null;
  return getLiveDetail(orderId);
}

// ---------------------------------------------------------------------
// Kitchen tab (kitchen screen ON)
// ---------------------------------------------------------------------
async function kitchen(): Promise<KitchenResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: L.errors.generic };
  const orders = await getKitchenOrders(ctx.current.id);
  return orders ? { ok: true, orders } : { ok: false, error: L.errors.generic };
}

export async function getKitchenAction(): Promise<KitchenResult> {
  return kitchen();
}

/** The kitchen's ONE button: Ready (the order moves on everywhere). */
export async function kitchenReadyAction(orderId: string): Promise<KitchenResult> {
  if (!UUID.test(orderId)) return { ok: false, error: L.errors.generic };
  const { error } = await (await createClient()).rpc("order_stage", { p_order_id: orderId, p_stage: "ready", p_prep: null });
  if (error) return { ok: false, error: friendly(error) };
  return kitchen();
}

/** Take a ready order off the kitchen screen (it stays Ready on the Orders board). */
export async function kitchenClearAction(orderId: string): Promise<KitchenResult> {
  if (!UUID.test(orderId)) return { ok: false, error: L.errors.generic };
  const { error } = await (await createClient()).rpc("kitchen_set_state", { p_order_id: orderId, p_state: "done" });
  if (error) return { ok: false, error: friendly(error) };
  return kitchen();
}
