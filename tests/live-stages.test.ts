import { test } from "node:test";
import assert from "node:assert/strict";
import { beirutDayStart, boardColumns, bulkFits, bulkFor, columnOf, inKitchen, movesFor, STAGES, type DeliveryBy, type MoveCtx } from "../lib/orders/stages";
import { bulkLabel, columnLabel, moveLabel, stageLabel } from "../lib/orders/labels";

const BYS: DeliveryBy[] = ["company", "own", "both"];
const company: MoveCtx = { by: "company", kitchenOn: false };
const own: MoveCtx = { by: "own", kitchenOn: false };

test("columns per delivery setting (left → right)", () => {
  assert.deepEqual(boardColumns("company"), ["new", "confirmed", "ready", "on_way", "done"]);
  assert.deepEqual(boardColumns("own"), ["new", "confirmed", "preparing", "on_way", "done"]);
  assert.deepEqual(boardColumns("both"), ["new", "confirmed", "preparing", "ready", "on_way", "done"]);
  assert.deepEqual(BYS.map((b) => columnLabel("on_way", b, false)), ["In transit", "Out for delivery", "On the way"]);
  assert.equal(columnLabel("ready", "company", false), "Ready for pickup");
  assert.equal(columnLabel("preparing", "own", false), "Packing");
  assert.equal(columnLabel("preparing", "own", true), "Preparing");
});

test("every stage lands in exactly one existing column, for every setting", () => {
  for (const by of BYS) for (const s of STAGES) assert.ok(boardColumns(by).includes(columnOf(s, by)), `${s} / ${by}`);
  assert.equal(columnOf("preparing", "company"), "confirmed");
  assert.equal(columnOf("ready", "own"), "preparing");
  assert.equal(columnOf("in_transit", "both"), "on_way");
  for (const s of ["delivered", "picked_up", "served", "returned"] as const) assert.equal(columnOf(s, "own"), "done");
});

test("moves: company shop, delivery (shop items)", () => {
  const o = { method: "delivery" as const, kitchen: false };
  assert.deepEqual(movesFor({ ...o, stage: "new" }, company), ["confirmed"]);
  assert.deepEqual(movesFor({ ...o, stage: "confirmed" }, company), ["ready", "in_transit"]);
  assert.deepEqual(movesFor({ ...o, stage: "ready" }, company), ["in_transit"]);
  assert.deepEqual(movesFor({ ...o, stage: "in_transit" }, company), ["delivered"]);
  assert.deepEqual(movesFor({ ...o, stage: "delivered" }, company), []);
  assert.equal(moveLabel("ready", o, "company"), "Ready for pickup");
  assert.equal(moveLabel("in_transit", o, "company"), "Handed to the delivery company");
});

test("moves: own drivers, delivery — Packing for shop items, Out for delivery", () => {
  const o = { method: "delivery" as const, kitchen: false };
  assert.deepEqual(movesFor({ ...o, stage: "confirmed" }, own), ["preparing", "ready", "out_for_delivery"]);
  assert.equal(moveLabel("preparing", o, "own"), "Packing");
  assert.deepEqual(movesFor({ ...o, stage: "ready" }, own), ["out_for_delivery"]);
  assert.deepEqual(movesFor({ ...o, stage: "out_for_delivery" }, own), ["delivered"]);
  assert.deepEqual(movesFor({ ...o, stage: "ready" }, { by: "both", kitchenOn: false }), ["in_transit", "out_for_delivery"]);
});

test("moves: pickup goes Ready → Picked up", () => {
  const o = { method: "pickup" as const, kitchen: false };
  assert.deepEqual(movesFor({ ...o, stage: "confirmed" }, company), ["ready"]);
  assert.deepEqual(movesFor({ ...o, stage: "ready" }, company), ["picked_up"]);
  assert.equal(moveLabel("ready", o, "company"), "Ready");
});

test("restaurant orders: kitchen screen ON = the kitchen presses Ready (no buttons meanwhile)", () => {
  const on: MoveCtx = { by: "own", kitchenOn: true };
  const o = { method: "delivery" as const, kitchen: true };
  assert.equal(inKitchen({ ...o, stage: "confirmed" }, on), true);
  assert.deepEqual(movesFor({ ...o, stage: "confirmed" }, on), []);
  assert.deepEqual(movesFor({ ...o, stage: "preparing" }, on), []);
  assert.deepEqual(movesFor({ ...o, stage: "ready" }, on), ["out_for_delivery"]);
  // Kitchen screen OFF: the card itself has Preparing → Ready; no hand-over before Ready.
  assert.deepEqual(movesFor({ ...o, stage: "confirmed" }, own), ["preparing", "ready"]);
  assert.deepEqual(movesFor({ ...o, stage: "preparing" }, own), ["ready"]);
  assert.equal(moveLabel("preparing", o, "own"), "Preparing");
  assert.equal(stageLabel("ready", { method: "pickup", kitchen: true }, "own"), "Ready");
});

test("bulk: per column, and only orders that can really make the move", () => {
  assert.deepEqual(bulkFor("new", "company"), ["confirm"]);
  assert.deepEqual(bulkFor("ready", "company"), ["handed"]);
  assert.deepEqual(bulkFor("on_way", "own"), ["delivered"]);
  assert.deepEqual(bulkFor("done", "both"), []);
  assert.equal(bulkLabel("handed", "company"), "Handed to the delivery company");
  assert.equal(bulkLabel("ready", "company"), "Ready for pickup");
  const delivery = { method: "delivery" as const, kitchen: false, stage: "ready" as const };
  const pickup = { method: "pickup" as const, kitchen: false, stage: "ready" as const };
  assert.equal(bulkFits("handed", delivery, company), true);
  assert.equal(bulkFits("handed", pickup, company), false); // a pickup can't be handed to a courier
  assert.equal(bulkFits("confirm", { ...delivery, stage: "new" }, company), true);
  assert.equal(bulkFits("delivered", delivery, company), false);
});

test("Done today starts at midnight in Lebanon (winter UTC+2, summer UTC+3)", () => {
  assert.equal(beirutDayStart(Date.UTC(2026, 11, 11, 21, 59)).toISOString(), "2026-12-10T22:00:00.000Z"); // 23:59 Beirut
  assert.equal(beirutDayStart(Date.UTC(2026, 11, 11, 22, 1)).toISOString(), "2026-12-11T22:00:00.000Z"); // 00:01 next day
  assert.equal(beirutDayStart(Date.UTC(2026, 6, 1, 12)).toISOString(), "2026-06-30T21:00:00.000Z");
});

test("cash to collect: unpaid cash orders only, added to the cent", async () => {
  const { cashToCollect } = await import("../lib/orders/stages");
  const r = cashToCollect([
    { total: 12.1, status: "pending", payment: "cod" },
    { total: 0.2, status: "pending", payment: "cod" },
    { total: 30, status: "paid", payment: "cod" }, // already paid
    { total: 18, status: "pending", payment: "whish" }, // paid by Whish
    { total: 70, status: "pending", payment: "cod", paidBefore: 25 }, // edited up: only the rest
    { total: 70, status: "pending", payment: "whish", paidBefore: 25 }, // the rest asked on Whish
  ]);
  assert.deepEqual(r, { amount: 57.3, count: 3 });
  assert.deepEqual(cashToCollect([]), { amount: 0, count: 0 });
});
