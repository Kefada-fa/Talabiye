import { test } from "node:test";
import assert from "node:assert/strict";
import { stepsFor, stillMoving, trackMode, trackState, waitsForWhish, whishOverdue } from "../lib/orders/track";

const base = { method: "delivery" as const, courier: "company" as const, stage: "new", status: "unconfirmed", returned: false };

test("track: steps per mode (company / own / not decided / pickup / dine-in)", () => {
  assert.deepEqual(stepsFor("company"), ["received", "confirmed", "packed", "in_transit", "delivered"]);
  assert.deepEqual(stepsFor("own"), ["received", "confirmed", "packed", "out_for_delivery", "delivered"]);
  assert.deepEqual(stepsFor("pickup"), ["received", "confirmed", "ready", "picked_up"]);
  assert.equal(trackMode({ method: "delivery", courier: null }), "delivery");
  assert.equal(trackMode({ method: "pickup", courier: "company" }), "pickup");
});

test("track: where a company order is", () => {
  assert.equal(trackState(base).current, "received");
  assert.equal(trackState({ ...base, stage: "confirmed", status: "pending" }).current, "confirmed");
  assert.equal(trackState({ ...base, stage: "ready", status: "pending" }).current, "packed");
  const t = trackState({ ...base, stage: "in_transit", status: "pending" });
  assert.equal(t.current, "in_transit");
  assert.equal(t.progress, 75);
  assert.deepEqual(t.steps.map((s) => s.done), [true, true, true, true, false]);
  const d = trackState({ ...base, stage: "delivered", status: "pending" });
  assert.equal(d.finished, true);
  assert.equal(d.progress, 100);
  assert.equal(stillMoving(d), false);
});

test("track: own driver and pickup", () => {
  assert.equal(trackState({ ...base, courier: "own", stage: "out_for_delivery" }).current, "out_for_delivery");
  const p = { ...base, method: "pickup" as const, courier: null };
  assert.equal(trackState({ ...p, stage: "preparing" }).current, "confirmed");
  assert.equal(trackState({ ...p, stage: "ready" }).current, "ready");
  assert.equal(trackState({ ...p, stage: "picked_up", status: "paid" }).finished, true);
});

test("track: stopped orders show no step", () => {
  const c = trackState({ ...base, stage: null, status: "cancelled" });
  assert.equal(c.end, "cancelled");
  assert.equal(c.current, null);
  assert.equal(c.steps.some((s) => s.done), false);
  assert.equal(trackState({ ...base, stage: "returned", status: "paid", returned: true }).end, "returned");
  assert.equal(trackState({ ...base, stage: "returned", status: "refused", returned: true }).end, "returned");
  assert.equal(stillMoving(c), false);
  assert.equal(stillMoving(trackState(base)), true);
});

test("track: the Whish box only while the payment is awaited", () => {
  assert.equal(waitsForWhish({ payment: "whish", status: "unconfirmed", whish: { status: "waiting" } }), true);
  assert.equal(waitsForWhish({ payment: "whish", status: "pending", whish: { status: "proof" } }), true);
  assert.equal(waitsForWhish({ payment: "whish", status: "paid", whish: { status: "received" } }), false);
  assert.equal(waitsForWhish({ payment: "whish", status: "cancelled", whish: { status: "waiting" } }), false);
  assert.equal(waitsForWhish({ payment: "cod", status: "pending", whish: null }), false);
});

test("track: Whish overdue only once the time has passed", () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  assert.equal(whishOverdue("2026-12-09T09:59:00Z", now), true);
  assert.equal(whishOverdue("2026-12-09T10:01:00Z", now), false);
  assert.equal(whishOverdue(null, now), false);
});
