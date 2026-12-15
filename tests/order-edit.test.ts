import { test } from "node:test";
import assert from "node:assert/strict";
import { canEditOrder, editMoney, owedAfterEdit } from "../lib/orders/edit";
import { discountFor } from "../lib/orders/new-order";

const open = { status: "pending", stage: "confirmed", tableRound: false, handedOver: false, balanceOpen: false };

test("edit: only before the hand-over (same rule as order_edit)", () => {
  assert.equal(canEditOrder(open), true);
  assert.equal(canEditOrder({ ...open, status: "unconfirmed", stage: "new" }), true);
  assert.equal(canEditOrder({ ...open, status: "paid", stage: "ready" }), true);
  assert.equal(canEditOrder({ ...open, stage: "in_transit" }), false);
  assert.equal(canEditOrder({ ...open, stage: "delivered" }), false);
  assert.equal(canEditOrder({ ...open, status: "cancelled", stage: null }), false);
  assert.equal(canEditOrder({ ...open, tableRound: true }), false);
  assert.equal(canEditOrder({ ...open, handedOver: true }), false);
  assert.equal(canEditOrder({ ...open, balanceOpen: true }), false);
});

test("edit: owes / refund from the money already received", () => {
  // Not paid yet (cash on delivery): nothing to show.
  assert.equal(editMoney({ status: "pending", total: 28, refundOwed: null, paidBefore: null, depositPaid: 0 }, 53), null);
  // Paid $25 (Whish), now $50: owes $25. Now $15: refund $10.
  assert.deepEqual(editMoney({ status: "paid", total: 25, refundOwed: null, paidBefore: null, depositPaid: 0 }, 50), { owes: 25, refund: 0 });
  assert.deepEqual(editMoney({ status: "paid", total: 25, refundOwed: null, paidBefore: null, depositPaid: 0 }, 15), { owes: 0, refund: 10 });
  // Already a refund owed: the money received was total + refund.
  assert.deepEqual(editMoney({ status: "paid", total: 25, refundOwed: 25, paidBefore: null, depositPaid: 0 }, 50), { owes: 0, refund: 0 });
  // Back to pending after an edit (paid $25 before) with a $5 deposit, now $40: owes $10.
  assert.deepEqual(editMoney({ status: "pending", total: 60, refundOwed: null, paidBefore: 25, depositPaid: 5 }, 40), { owes: 10, refund: 0 });
  assert.equal(owedAfterEdit({ status: "pending", total: 50, paidBefore: 25, depositPaid: 0 }), 25);
  assert.equal(owedAfterEdit({ status: "paid", total: 50, paidBefore: 25, depositPaid: 0 }), null);
  assert.equal(owedAfterEdit({ status: "pending", total: 50, paidBefore: null, depositPaid: 0 }), null);
});

test("discount as an amount ($ off) — used when editing", () => {
  assert.equal(discountFor(50, 3, { mode: "amount", value: "5" }).amount, 5);
  assert.equal(discountFor(50, 3, { mode: "amount", value: "5" }).total, 48);
  assert.equal(discountFor(50, 3, { mode: "amount", value: "51" }).problem, "tooBig");
  assert.equal(discountFor(50, 3, { mode: "amount", value: "x" }).problem, "number");
});

test("S12-2: edit Review = the panel's Whish amount (items-only Whish: the $4 fee stays the driver's)", async () => {
  const { editReview } = await import("../lib/orders/edit");
  // Paid $14 on Whish for the items; edited up to $32 of items; the screen total includes the $4 delivery fee.
  const r = editReview({ status: "paid", total: 14, refundOwed: null, paidBefore: null, depositPaid: 0, courier: true }, 36, 4);
  assert.deepEqual(r, { shopTotal: 32, owes: 18, refund: 0, whish: 18, cashFee: 4 });
  // A normal order: the fee is part of the shop's total.
  const n = editReview({ status: "paid", total: 18, refundOwed: null, paidBefore: null, depositPaid: 0, courier: false }, 22, 4);
  assert.equal(n?.owes, 4);
});
