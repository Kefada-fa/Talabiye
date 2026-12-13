"use server";

import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { createClient } from "@/lib/supabase/server";
import { getBillHistory, getTablesBoard } from "@/lib/backoffice/tables";
import type { BoardHistory, TablesBoard } from "@/lib/backoffice/tables-types";
import { ORDER_ERROR_STATE, orderErrorText } from "@/lib/checkout/order-errors";

/*
 * Tables board actions (members; some owners only). The shop always comes
 * from the server's dashboard context; every database function checks
 * membership / ownership and the allowed steps again.
 */
const e = t.backoffice.tables.errors;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BoardResult = { ok: true; board: TablesBoard } | { ok: false; error: string };

async function fresh(): Promise<BoardResult> {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false, error: e.generic };
  const board = await getTablesBoard(ctx.current.id, ctx.current.role === "owner");
  return board ? { ok: true, board } : { ok: false, error: e.generic };
}

function friendly(error: { code?: string; message: string; details?: string | null }): string {
  if (error.code === ORDER_ERROR_STATE) return orderErrorText(error.message, error.details) ?? e.generic;
  if (error.code === "42501") return /owner/i.test(error.message) ? e.owners : e.generic;
  console.error("[tables]", error.message);
  // Our own function messages are written for people.
  return /violates|syntax|invalid input|permission|duplicate|null value/i.test(error.message) ? e.generic : error.message;
}

async function run(fn: string, args: Record<string, unknown>): Promise<BoardResult> {
  const { error } = await (await createClient()).rpc(fn, args);
  if (error) return { ok: false, error: friendly(error) };
  return fresh();
}

const id = (x: unknown): x is string => typeof x === "string" && UUID.test(x);
const reason = (x: unknown) => (typeof x === "string" ? x.trim().slice(0, 300) : "");

/** The board asks every few seconds. */
export async function getTablesBoardAction(): Promise<BoardResult> {
  return fresh();
}

/** Kitchen screen off: a round's Preparing / Ready; Served when it reached the table. */
export async function roundStageAction(orderId: string, move: "preparing" | "ready" | "served") {
  if (!id(orderId) || !["preparing", "ready", "served"].includes(move)) return { ok: false as const, error: e.generic };
  return run("order_stage", { p_order_id: orderId, p_stage: move, p_prep: null });
}

export async function confirmRoundAction(orderId: string) {
  return id(orderId) ? run("table_round_confirm", { p_order: orderId }) : { ok: false as const, error: e.generic };
}
export async function rejectRoundAction(orderId: string, why: string) {
  return id(orderId) ? run("table_round_reject", { p_order: orderId, p_reason: reason(why) }) : { ok: false as const, error: e.generic };
}
export async function blockPhoneAction(orderId: string, why: string) {
  if (!id(orderId) || !reason(why)) return { ok: false as const, error: e.reason };
  return run("block_device", { p_order: orderId, p_reason: reason(why) });
}
export async function unblockPhoneAction(blockId: string) {
  return id(blockId) ? run("unblock_device", { p_block: blockId }) : { ok: false as const, error: e.generic };
}
export async function pauseTablesAction(paused: boolean) {
  const ctx = await getDashboardContext();
  if (!ctx.current) return { ok: false as const, error: e.generic };
  return run("set_table_ordering_paused", { p_shop: ctx.current.id, p_paused: paused === true });
}
export async function clearCallAction(tableId: string, what: "waiter" | "bill") {
  if (!id(tableId) || (what !== "waiter" && what !== "bill")) return { ok: false as const, error: e.generic };
  return run("table_clear_call", { p_table: tableId, p_what: what });
}

type Choices = { addons: { group_id: string; option_id: string }[]; removals: string[]; note: string; deal: { step_id: string; product_id: string }[] };
type ItemIn = { product_id: string; variant_id: string | null; quantity: number; choices?: Choices };

/** Items from the board's picker → place_order's shape (the database checks what they mean). */
function readItems(x: unknown): ItemIn[] | null {
  if (!Array.isArray(x) || x.length === 0 || x.length > 30) return null;
  const out: ItemIn[] = [];
  for (const raw of x) {
    const i = raw as Record<string, unknown>;
    if (!id(i?.product_id) || (i.variant_id !== null && !id(i.variant_id))) return null;
    if (!Number.isInteger(i.quantity) || (i.quantity as number) < 1 || (i.quantity as number) > 99) return null;
    const c = readChoices(i.choices);
    if (i.choices != null && !c) return null;
    out.push({ product_id: i.product_id as string, variant_id: (i.variant_id as string | null) ?? null, quantity: i.quantity as number, ...(c ? { choices: c } : {}) });
  }
  return out;
}
function readChoices(x: unknown): Choices | null {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  const addons = Array.isArray(c.addons) ? c.addons : [];
  const deal = Array.isArray(c.deal) ? c.deal : [];
  const removals = Array.isArray(c.removals) ? c.removals : [];
  if (addons.length > 60 || deal.length > 4 || removals.length > 12) return null;
  if (!addons.every((a) => id((a as Record<string, unknown>)?.group_id) && id((a as Record<string, unknown>)?.option_id))) return null;
  if (!deal.every((d) => id((d as Record<string, unknown>)?.step_id) && id((d as Record<string, unknown>)?.product_id))) return null;
  if (!removals.every((r) => typeof r === "string" && r.length <= 40)) return null;
  const note = typeof c.note === "string" ? c.note.trim().slice(0, 140) : "";
  return {
    addons: addons.map((a) => ({ group_id: (a as Record<string, string>).group_id, option_id: (a as Record<string, string>).option_id })),
    removals: removals as string[],
    note,
    deal: deal.map((d) => ({ step_id: (d as Record<string, string>).step_id, product_id: (d as Record<string, string>).product_id })),
  };
}

/** "+ Add item": a new round (orderId null) or into an existing round. */
export async function addItemsAction(tableId: string, orderId: string | null, items: unknown) {
  const list = readItems(items);
  if (!id(tableId) || (orderId !== null && !id(orderId)) || !list) return { ok: false as const, error: e.generic };
  return run("table_add_items", { p_table: tableId, p_order: orderId, p_items: list });
}

/** Change a line: quantity, or quantity + picks (choices null = keep the picks). */
export async function editLineAction(itemId: string, quantity: number, choices: unknown, why: string) {
  if (!id(itemId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return { ok: false as const, error: e.generic };
  const c = choices == null ? null : readChoices(choices);
  if (choices != null && !c) return { ok: false as const, error: e.generic };
  return run("table_edit_line", { p_item: itemId, p_quantity: quantity, p_choices: c, p_reason: reason(why) || null });
}
export async function cancelLineAction(itemId: string, why: string) {
  if (!id(itemId) || !reason(why)) return { ok: false as const, error: e.reason };
  return run("table_cancel_line", { p_item: itemId, p_reason: reason(why) });
}
export async function priceLineAction(itemId: string, price: number, why: string) {
  if (!id(itemId) || !Number.isFinite(price) || price < 0 || price > 100000) return { ok: false as const, error: e.price };
  if (!reason(why)) return { ok: false as const, error: e.reason };
  return run("table_price_line", { p_item: itemId, p_price: Math.round(price * 100) / 100, p_reason: reason(why) });
}
export async function moveRoundAction(orderId: string, tableId: string) {
  return id(orderId) && id(tableId) ? run("table_move_round", { p_order: orderId, p_table: tableId }) : { ok: false as const, error: e.generic };
}
export async function moveBillAction(billId: string, tableId: string) {
  return id(billId) && id(tableId) ? run("table_move_bill", { p_bill: billId, p_table: tableId }) : { ok: false as const, error: e.generic };
}
export async function closeBillAction(billId: string, paidWith: "cash" | "card" | "whish") {
  if (!id(billId) || !["cash", "card", "whish"].includes(paidWith)) return { ok: false as const, error: e.generic };
  return run("table_close_bill", { p_bill: billId, p_paid_with: paidWith });
}
export async function reopenBillAction(billId: string, why: string) {
  if (!id(billId) || !reason(why)) return { ok: false as const, error: e.reason };
  return run("table_reopen_bill", { p_bill: billId, p_reason: reason(why) });
}
export async function billHistoryAction(billId: string): Promise<BoardHistory[]> {
  return id(billId) ? getBillHistory(billId) : [];
}

/** OWNERS: "New code" — the old sticker / saved link stops working at once. */
export async function newTableCodeAction(tableId: string) {
  return id(tableId) ? run("new_table_code", { p_table: tableId }) : { ok: false as const, error: e.generic };
}

export type TableInput = { id: string | null; name: string; seats: number | null; zone: string | null; visible: boolean };

/** OWNERS: Settings → Restaurant → Tables (the whole list, in order). */
export async function saveTablesAction(list: TableInput[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await getDashboardContext();
  if (!ctx.current || ctx.current.role !== "owner") return { ok: false, error: e.owners };
  if (!Array.isArray(list) || list.length > 100) return { ok: false, error: e.tables };
  const clean = [];
  for (const x of list) {
    const name = typeof x?.name === "string" ? x.name.trim().toUpperCase() : "";
    const zone = typeof x?.zone === "string" ? x.zone.trim() : "";
    const seats = x?.seats === null || x?.seats === undefined ? null : Number(x.seats);
    if (!/^[A-Z0-9]{1,20}$/.test(name) || zone.length > 30 || /<\/?[a-z!]/i.test(zone)) return { ok: false, error: e.tables };
    if (seats !== null && (!Number.isInteger(seats) || seats < 1 || seats > 50)) return { ok: false, error: e.tables };
    if (x.id !== null && !id(x.id)) return { ok: false, error: e.generic };
    clean.push({ id: x.id, name, seats, zone: zone || null, visible: x.visible !== false });
  }
  const { error } = await (await createClient()).rpc("save_tables", { p_shop: ctx.current.id, p_tables: clean });
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true };
}

// ---------------------------------------------------------------------
// Loyalty on a bill (Step 10b++ Part 2): who earns + the reward (members)
// ---------------------------------------------------------------------
export type BillLoyalty = {
  kind: string;
  customerId: string | null;
  reward: { label: string; amount: number } | null;
  perCard: number;
  customers: { id: string; name: string; phoneEnd: string; addedBy: string | null; stamps: number | null; points: number | null }[];
};
export async function billLoyaltyAction(billId: string): Promise<BillLoyalty | null> {
  if (!id(billId)) return null;
  const { data, error } = await (await createClient()).rpc("table_bill_loyalty", { p_bill: billId });
  if (error || !data) return null;
  const d = data as Record<string, unknown>;
  const rw = d.reward as { label?: string; amount?: number | string } | null;
  return {
    kind: String(d.kind ?? "off"),
    customerId: (d.customer_id as string | null) ?? null,
    reward: rw ? { label: String(rw.label ?? ""), amount: Number(rw.amount ?? 0) } : null,
    perCard: Number(d.per_card ?? 8),
    customers: ((d.customers ?? []) as Record<string, unknown>[]).map((c) => ({
      id: String(c.id), name: String(c.name ?? ""), phoneEnd: String(c.phone_end ?? ""),
      addedBy: (c.added_by as string | null) ?? null,
      stamps: c.stamps == null ? null : Number(c.stamps), points: c.points == null ? null : Number(c.points),
    })),
  };
}
export async function billAddPhoneAction(billId: string, phone: string, name: string) {
  if (!id(billId) || phone.length > 20 || name.length > 100) return { ok: false as const, error: e.generic };
  return run("table_bill_add_phone", { p_bill: billId, p_phone: phone, p_name: name || null });
}
export async function billSetCustomerAction(billId: string, customerId: string) {
  return id(billId) && id(customerId) ? run("table_bill_set_customer", { p_bill: billId, p_customer: customerId }) : { ok: false as const, error: e.generic };
}
export async function billRemoveRewardAction(billId: string) {
  return id(billId) ? run("table_bill_reward_remove", { p_bill: billId }) : { ok: false as const, error: e.generic };
}
