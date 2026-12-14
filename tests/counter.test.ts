import { test } from "node:test";
import assert from "node:assert/strict";
import { cashChange, formatLbp, readAmount } from "../lib/orders/counter";

test("amounts: commas / spaces allowed, empty = nothing, letters = not a number", () => {
  assert.equal(readAmount("1,342,500"), 1342500);
  assert.equal(readAmount(" 25.5 "), 25.5);
  assert.equal(readAmount(""), null);
  assert.ok(Number.isNaN(readAmount("12a") as number));
});

test("change in $ and LBP (rate 89,500; LBP change rounded to the nearest 1,000)", () => {
  assert.deepEqual(cashChange(25, "30", "", 89500), { paid: 30, change: 5, changeLbp: 448000, missing: 0, problem: null });
  assert.deepEqual(cashChange(25, "10", "1,342,500", 89500), { paid: 25, change: 0, changeLbp: 0, missing: 0, problem: null });
  assert.deepEqual(cashChange(25, "", "2,500,000", 89500), { paid: 27.93, change: 2.93, changeLbp: 262000, missing: 0, problem: null });
  assert.deepEqual(cashChange(25, "20", "", 89500), { paid: 20, change: null, changeLbp: null, missing: 5, problem: null });
  assert.deepEqual(cashChange(25, "", "", 89500), { paid: null, change: null, changeLbp: null, missing: 0, problem: null });
  assert.equal(cashChange(25, "", "100000", null).problem, "noRate");
  assert.equal(cashChange(25, "x", "", 89500).problem, "number");
  assert.equal(cashChange(25, "30", "", null).changeLbp, null);
  assert.equal(formatLbp(448000), "448,000 LBP");
});
