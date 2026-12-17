"use server";

import { fill, t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { getKitchenOrders, type KitchenOrder } from "@/lib/restaurant/kitchen";
import { getLiveBoard, getLiveDetail, getLiveNeeds, NO_NEEDS, type LiveBoard, type LiveDetail, type LiveNeeds } from "@/lib/orders/live";
import type { BulkAction, Move } from "@/lib/orders/stages";
import { isReturnReason } from "@/lib/orders/returns";
import { NO_COMPANY, parseFee } from "@/lib/orders/balances";
import { shopUrl } from "@/lib/storefront/shop-url";
import { kickOutbox } from "@/lib/notifications/outbox";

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

/** "City Express doesn't deliver to: GLOD-0031 Akkar, …" (orders_handover's company_no_coverage details). */
function noCoverage(details: string | null | undefined): string {
  try {
    const d = JSON.parse(details ?? "") as { company?: string; orders?: { number?: string; place?: string }[] };
    const list = (d.orders ?? []).map((o) => `${o.number ?? ""} ${o.place ?? ""}`.trim()).join(", ");
    return fill(L.delivery.noCoverage, { company: d.company ?? "", list });
  } catch {
    return L.errors.generic;
  }
}

function friendly(error: { message: string }): string {
  console.error("[live]", error.message);
  // Our own function messages are written for people.
  return /violates|syntax|invalid input|permission|not found|function|column/i.test(error.message) ? L.errors.generic : error.message;
}

async function board(): Promise<BoardResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: L.errors.generic };
  // Confirms queue the customer's invoice email; every board refresh also sends what's due (retries).
  kickOutbox();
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
  kickOutbox();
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
// Money: Whish + deposits (Step 11 A2)
// ---------------------------------------------------------------------
async function orderRpc(fn: string, args: Record<string, unknown>): Promise<BoardResult> {
  const { error } = await (await createClient()).rpc(fn, args);
  if (error) return { ok: false, error: friendly(error) };
  return board();
}

/** OWNERS: correct the customer's email (until the order has earned; history "Email corrected by …"). */
export async function setOrderEmailAction(orderId: string, email: string): Promise<BoardResult> {
  if (!UUID.test(orderId) || typeof email !== "string" || email.length > 254) return { ok: false, error: L.errors.generic };
  return orderRpc("order_set_email", { p_order: orderId, p_email: email.trim() || null });
}

/** Step 13.5: email the invoice again (to the order's current email; right email_resend, checked in the DB). */
export async function resendInvoiceEmailAction(orderId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!UUID.test(orderId)) return { ok: false, error: L.errors.generic };
  const { error } = await (await createClient()).rpc("email_resend", { p_order: orderId });
  if (error) return { ok: false, error: error.code === "42501" ? L.errors.generic : friendly(error) };
  kickOutbox(true);
  return { ok: true };
}

/** "Whish received": paid at once, the order keeps moving. */
export async function whishReceivedAction(orderId: string): Promise<BoardResult> {
  return UUID.test(orderId) ? orderRpc("whish_received", { p_order_id: orderId }) : { ok: false, error: L.errors.generic };
}

/** The customer will pay cash instead. */
export async function whishToCashAction(orderId: string): Promise<BoardResult> {
  return UUID.test(orderId) ? orderRpc("whish_to_cash", { p_order_id: orderId }) : { ok: false, error: L.errors.generic };
}

/** Ask for a deposit (USD, more than 0, at most the total — the database checks too). */
export async function requestDepositAction(orderId: string, amount: number): Promise<BoardResult> {
  if (!UUID.test(orderId) || !Number.isFinite(amount) || amount <= 0 || amount > 100000 || Math.round(amount * 100) !== amount * 100) {
    return { ok: false, error: L.money.depositBad };
  }
  return orderRpc("request_deposit", { p_order_id: orderId, p_amount: amount });
}

export async function depositPaidAction(orderId: string): Promise<BoardResult> {
  return UUID.test(orderId) ? orderRpc("deposit_paid", { p_order_id: orderId }) : { ok: false, error: L.errors.generic };
}

/**
 * The customer's Whish screenshot: a link that works for 2 minutes. Made with
 * the member's OWN session — storage only lets members of the order's shop see it.
 */
export async function proofUrlAction(orderId: string, index = 0): Promise<string | null> {
  if (!UUID.test(orderId) || !Number.isInteger(index) || index < 0 || index > 1) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("orders").select("whish_proofs, whish_proof_path").eq("id", orderId).maybeSingle();
  const list = Array.isArray(data?.whish_proofs) ? (data.whish_proofs as string[]) : [];
  const path = list[index] ?? (index === 0 ? (data?.whish_proof_path as string | null | undefined) : null);
  if (!path) return null;
  const { data: signed } = await supabase.storage.from("payment-proofs").createSignedUrl(path, 120);
  return signed?.signedUrl ?? null;
}

/** The "Ask for a review" link of a paid order (null until the order is paid). */
export async function reviewLinkAction(orderId: string): Promise<string | null> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !UUID.test(orderId)) return null;
  const { data, error } = await (await createClient()).rpc("order_review_token", { p_order_id: orderId });
  if (error || typeof data !== "string" || !data) return null;
  return shopUrl(ctx.current.slug, `/review/${data}`);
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

// ---------------------------------------------------------------------
// Delivery companies, drivers, hand-overs, cash (Step 11 B1)
// ---------------------------------------------------------------------
const TRACKING = /^[A-Za-z0-9][A-Za-z0-9 ._/#-]{0,39}$/;
const validIds = (ids: unknown, max = 200): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.length <= max && ids.every((i) => typeof i === "string" && UUID.test(i));

export type HandoverResult = { ok: true; board: LiveBoard; handover: { id: string; number: number } } | { ok: false; error: string };

/**
 * Hand orders to a delivery company (with optional tracking numbers) or send
 * them out with one of the shop's drivers — all or nothing.
 */
export async function handoverAction(
  ids: string[],
  kind: "company" | "driver",
  partnerId: string | null,
  tracking: Record<string, string>,
): Promise<HandoverResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current || !validIds(ids) || (kind !== "company" && kind !== "driver") || (partnerId !== null && !UUID.test(partnerId))) {
    return { ok: false, error: L.errors.generic };
  }
  const track: Record<string, string> = {};
  for (const id of ids) {
    const v = typeof tracking?.[id] === "string" ? tracking[id].trim() : "";
    if (!v) continue;
    if (kind !== "company" || !TRACKING.test(v)) return { ok: false, error: L.errors.tracking };
    track[id] = v;
  }
  const { data, error } = await (await createClient()).rpc("orders_handover", {
    p_shop_id: ctx.current.id, p_ids: ids, p_kind: kind, p_partner: partnerId, p_tracking: track,
  });
  if (error) return { ok: false, error: error.message === "company_no_coverage" ? noCoverage(error.details) : friendly(error) };
  const h = data as { handover_id?: string; number?: number } | null;
  const b = await board();
  if (!b.ok || !h?.handover_id) return b.ok ? { ok: false, error: L.errors.generic } : b;
  return { ok: true, board: b.board, handover: { id: String(h.handover_id), number: Number(h.number) } };
}

/** The tracking number of one delivery order (empty = remove it). */
export async function setTrackingAction(orderId: string, tracking: string): Promise<BoardResult> {
  const v = typeof tracking === "string" ? tracking.trim() : "";
  if (!UUID.test(orderId) || (v !== "" && !TRACKING.test(v))) return { ok: false, error: L.errors.tracking };
  return orderRpc("order_set_tracking", { p_order_id: orderId, p_tracking: v || null });
}

/** It came back (Step 11 B2): reason, put back in stock or not, optional note ("other" needs one). */
export async function returnOrderAction(orderId: string, reason: string, restock: boolean, note: string): Promise<BoardResult> {
  const n = typeof note === "string" ? note.trim() : "";
  if (!UUID.test(orderId) || !isReturnReason(reason) || typeof restock !== "boolean" || n.length > 300) return { ok: false, error: L.returns.bad };
  if (reason === "other" && !n) return { ok: false, error: L.returns.noteNeeded };
  return orderRpc("order_return", { p_order_id: orderId, p_reason: reason, p_restock: restock, p_note: n || null });
}

/** The company fee of one order still open with its company (Step 11 B3). */
export async function setCompanyFeeAction(orderId: string, fee: string): Promise<BoardResult> {
  const v = typeof fee === "string" ? parseFee(fee) : undefined;
  if (!UUID.test(orderId) || v === undefined || v === null) return { ok: false, error: L.balances.badFee };
  return orderRpc("order_set_company_fee", { p_order_id: orderId, p_fee: v });
}

export type CollectResult = { ok: true; id: string } | { ok: false; error: string };

/** Collect from a delivery company: these orders are settled (all or nothing). A different amount needs a note. */
export async function collectAction(companyKey: string, ids: string[], received: string, note: string): Promise<CollectResult> {
  const ctx = await getDashboardContext();
  const n = typeof note === "string" ? note.trim() : "";
  const r = typeof received === "string" ? received.trim().replace(",", ".") : "";
  if (!ctx.current || !validIds(ids, 500) || (companyKey !== NO_COMPANY && !UUID.test(companyKey))) return { ok: false, error: L.errors.generic };
  if (!/^-?\d{1,6}(\.\d{1,2})?$/.test(r)) return { ok: false, error: L.balances.badAmount };
  if (n.length > 300) return { ok: false, error: L.errors.noteLong };
  const { data, error } = await (await createClient()).rpc("company_collect", {
    p_shop_id: ctx.current.id,
    p_company_id: companyKey === NO_COMPANY ? null : companyKey,
    p_ids: ids,
    p_received: Number(r),
    p_note: n || null,
  });
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true, id: String((data as { collection_id?: string } | null)?.collection_id ?? "") };
}

/** Undo a collection made by mistake (owners, the same day, a reason): its orders are due again. */
export async function undoCollectionAction(id: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  const n = typeof reason === "string" ? reason.trim() : "";
  if (!UUID.test(id)) return { ok: false, error: L.errors.generic };
  if (!n || n.length > 300) return { ok: false, error: L.balances.undoWhy };
  const { error } = await (await createClient()).rpc("company_collection_delete", { p_collection_id: id, p_reason: n });
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true };
}
