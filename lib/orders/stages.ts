/*
 * Where an order IS (its "stage"), separate from its money status.
 * ONE place for the Orders board: which column an order sits in, which
 * buttons it gets and which bulk actions a column offers. The database
 * (`private.move_order`) checks every move again.
 */

export type Stage =
  | "new"
  | "confirmed"
  | "preparing"
  | "ready"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "picked_up"
  | "served"
  | "returned";

export type DeliveryBy = "company" | "own" | "both";
export type Method = "delivery" | "pickup" | "dine_in";
export type ColumnId = "new" | "confirmed" | "preparing" | "ready" | "on_way" | "done";
/** A move a person can make (= the stage it goes to). */
export type Move = "confirmed" | "preparing" | "ready" | "in_transit" | "out_for_delivery" | "delivered" | "picked_up" | "served";
export type BulkAction = "confirm" | "ready" | "handed" | "out" | "delivered";

export const DONE_STAGES: readonly Stage[] = ["delivered", "picked_up", "served", "returned"];
export const STAGES: readonly Stage[] = [
  "new", "confirmed", "preparing", "ready", "in_transit", "out_for_delivery", "delivered", "picked_up", "served", "returned",
];

export const isStage = (x: unknown): x is Stage => typeof x === "string" && (STAGES as readonly string[]).includes(x);
export const isDeliveryBy = (x: unknown): x is DeliveryBy => x === "company" || x === "own" || x === "both";

/** The board's columns for the shop's delivery setting (left → right). */
export function boardColumns(by: DeliveryBy): ColumnId[] {
  if (by === "company") return ["new", "confirmed", "ready", "on_way", "done"];
  if (by === "own") return ["new", "confirmed", "preparing", "on_way", "done"];
  return ["new", "confirmed", "preparing", "ready", "on_way", "done"];
}

/** The column an order sits in (each order is in exactly one of `boardColumns(by)`). */
export function columnOf(stage: Stage, by: DeliveryBy): ColumnId {
  switch (stage) {
    case "new":
      return "new";
    case "confirmed":
      return "confirmed";
    case "preparing":
      return by === "company" ? "confirmed" : "preparing"; // company board: no Preparing column
    case "ready":
      return by === "own" ? "preparing" : "ready"; // own drivers: ready waits next to preparing
    case "in_transit":
    case "out_for_delivery":
      return "on_way";
    default:
      return "done";
  }
}

export type MoveCtx = {
  by: DeliveryBy;
  /** Restaurant mode's kitchen screen is on (then the kitchen presses Ready). */
  kitchenOn: boolean;
};

export type OrderForMoves = {
  stage: Stage;
  method: Method;
  /** A restaurant order (it has a kitchen state). */
  kitchen: boolean;
};

/** True while the kitchen screen owns this order (it shows "In the kitchen", no buttons). */
export const inKitchen = (o: OrderForMoves, ctx: MoveCtx): boolean =>
  ctx.kitchenOn && o.kitchen && (o.stage === "confirmed" || o.stage === "preparing");

/**
 * The buttons for one order, main one first. Statuses are pressed in ONE
 * place: with the kitchen screen on, the kitchen presses Ready for
 * restaurant orders.
 */
export function movesFor(o: OrderForMoves, ctx: MoveCtx): Move[] {
  const { stage, method } = o;
  if (stage === "new") return ["confirmed"];
  if (stage === "in_transit" || stage === "out_for_delivery") return ["delivered"];
  if (stage !== "confirmed" && stage !== "preparing" && stage !== "ready") return [];

  const out: Move[] = [];
  const kitchenOwns = inKitchen(o, ctx);
  if (!kitchenOwns && stage === "confirmed" && (o.kitchen || ctx.by !== "company")) out.push("preparing");
  if (!kitchenOwns && stage !== "ready") out.push("ready");
  if (stage === "ready") {
    if (method === "pickup") out.push("picked_up");
    if (method === "dine_in") out.push("served");
  }
  if (method === "delivery" && (stage === "ready" || !o.kitchen)) {
    if (ctx.by !== "own") out.push("in_transit");
    if (ctx.by !== "company") out.push("out_for_delivery");
  }
  // The main button = the step that follows: a ready order leaves the shop.
  if (stage === "ready") out.sort((a, b) => Number(a === "ready" || a === "preparing") - Number(b === "ready" || b === "preparing"));
  return out;
}

/** Bulk actions offered for the orders ticked in a column. */
export function bulkFor(col: ColumnId, by: DeliveryBy): BulkAction[] {
  switch (col) {
    case "new":
      return ["confirm"];
    case "confirmed":
    case "preparing":
      return by === "own" ? ["ready", "out"] : ["ready"];
    case "ready":
      return by === "company" ? ["handed"] : ["handed", "out"];
    case "on_way":
      return ["delivered"];
    default:
      return [];
  }
}

/** Which ticked orders a bulk action can move (the database refuses the whole batch otherwise). */
export function bulkFits(action: BulkAction, o: OrderForMoves, ctx: MoveCtx): boolean {
  const target: Move = action === "confirm" ? "confirmed" : action === "handed" ? "in_transit" : action === "out" ? "out_for_delivery" : action;
  return movesFor(o, ctx).includes(target);
}

/**
 * Cash the driver (or the delivery company) should hand back for these
 * orders: unpaid cash-on-delivery orders only, to the cent.
 */
export function cashToCollect(
  orders: { total: number; status: string; payment: string; deposit?: { status: string; amount: number }; whishCash?: number }[],
): { amount: number; count: number } {
  const open = orders.filter((o) => o.status === "unconfirmed" || o.status === "pending");
  // Cash orders, and Whish "items only" orders (the delivery fee is paid in cash).
  const cash = open.filter((o) => o.payment === "cod" || (o.whishCash ?? 0) > 0);
  // A deposit already paid (e.g. on Whish) is not collected again.
  const cents = cash.reduce((a, o) =>
    a + (o.payment === "cod"
      ? Math.max(0, Math.round(o.total * 100) - (o.deposit?.status === "paid" ? Math.round(o.deposit.amount * 100) : 0))
      : Math.round((o.whishCash ?? 0) * 100)), 0);
  return { amount: cents / 100, count: cash.length };
}

/** Start of today in Lebanon (for "Done today"). */
export function beirutDayStart(now: number): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Beirut", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const offset = wall - Math.floor(now / 1000) * 1000; // Beirut − UTC
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")) - offset);
}
