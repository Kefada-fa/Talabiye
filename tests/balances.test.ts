import { test } from "node:test";
import assert from "node:assert/strict";
import { balanceLine, balanceTotals, canUndoCollection, needsNote, parseFee, toCollectFromCustomer } from "../lib/orders/balances";

const base = { stage: "delivered", status: "pending", total: 45, deposit: { status: "none", amount: 0 }, companyFee: 3, returnFee: null };

test("balances: cash order = collect the total, due = total − fee", () => {
  assert.deepEqual(balanceLine(base), { kind: "delivered", collect: 45, fee: 3, due: 42 });
});

test("balances: Whish-paid order = nothing to collect, you owe the fee", () => {
  assert.deepEqual(balanceLine({ ...base, status: "paid" }), { kind: "delivered", collect: 0, fee: 3, due: -3 });
});

test("balances: a paid deposit is not collected again", () => {
  assert.equal(toCollectFromCustomer({ status: "pending", total: 45, deposit: { status: "paid", amount: 5 } }), 40);
  assert.equal(toCollectFromCustomer({ status: "pending", total: 45, deposit: { status: "requested", amount: 5 } }), 45);
  assert.deepEqual(balanceLine({ ...base, deposit: { status: "paid", amount: 5 } }), { kind: "delivered", collect: 40, fee: 3, due: 37 });
});

test("balances: returned parcel = minus the return fee (none = free)", () => {
  assert.deepEqual(balanceLine({ ...base, stage: "returned", status: "refused", returnFee: 2 }), { kind: "returned", collect: 0, fee: 2, due: -2 });
  assert.deepEqual(balanceLine({ ...base, stage: "returned", status: "cancelled" }), { kind: "returned", collect: 0, fee: 0, due: 0 });
  assert.equal(balanceLine({ ...base, stage: "in_transit" }), null);
});

test("balances: totals add up with cents", () => {
  const lines = [
    balanceLine({ ...base, total: 10.1, companyFee: 3.3 })!,
    balanceLine({ ...base, status: "paid", companyFee: 3 })!,
    balanceLine({ ...base, stage: "returned", returnFee: 2 })!,
  ];
  assert.deepEqual(balanceTotals(lines), { collect: 10.1, fee: 8.3, due: 1.8 });
});

test("balances: a different amount needs a note", () => {
  assert.equal(needsNote(42, 42), false);
  assert.equal(needsNote(42.1, 42.10000001), false);
  assert.equal(needsNote(42, 41), true);
  assert.equal(needsNote(-3, 0), true);
});

test("balances: fee field", () => {
  assert.equal(parseFee(""), null);
  assert.equal(parseFee(" 3 "), 3);
  assert.equal(parseFee("3,5"), 3.5);
  assert.equal(parseFee("0"), 0);
  assert.equal(parseFee("-1"), undefined);
  assert.equal(parseFee("1001"), undefined);
  assert.equal(parseFee("2.345"), undefined);
  assert.equal(parseFee("abc"), undefined);
});

test("balances: undo only by an owner, the same Beirut day, not posted, not undone", () => {
  const now = new Date("2026-12-08T20:00:00Z"); // 22:00 in Beirut
  const k = { createdAt: "2026-12-08T06:00:00Z", deletedAt: null, posted: false };
  assert.equal(canUndoCollection(k, true, now), true);
  assert.equal(canUndoCollection(k, false, now), false);
  assert.equal(canUndoCollection({ ...k, posted: true }, true, now), false);
  assert.equal(canUndoCollection({ ...k, deletedAt: "2026-12-08T07:00:00Z" }, true, now), false);
  // 23:30 Beirut on the 7th is yesterday, even though it is the 7th 21:30 UTC
  assert.equal(canUndoCollection({ ...k, createdAt: "2026-12-07T21:30:00Z" }, true, now), false);
  // 00:30 Beirut on the 8th = 22:30 UTC on the 7th → today
  assert.equal(canUndoCollection({ ...k, createdAt: "2026-12-07T22:30:00Z" }, true, now), true);
});

test("edited order: money paid before the edit is never collected again", () => {
  // Whish-paid $25, edited up to $70, then the customer pays the rest in cash (items-only Whish → cod, $4 fee back in).
  const cash = { stage: "delivered", status: "pending", total: 74, deposit: { status: "none", amount: 0 }, companyFee: 4, returnFee: null, paidBefore: 25 };
  assert.deepEqual(balanceLine(cash), { kind: "delivered", collect: 49, fee: 4, due: 45 });
  // Still waiting for the rest on Whish (items only): only the courier's fee is collected.
  assert.equal(toCollectFromCustomer({ status: "pending", total: 70, deposit: { status: "none", amount: 0 }, itemsOnlyWhish: true, courierFee: 4, paidBefore: 25 }), 4);
  // Paid in the end: nothing.
  assert.equal(toCollectFromCustomer({ status: "paid", total: 74, deposit: { status: "none", amount: 0 }, paidBefore: 25 }), 0);
});
