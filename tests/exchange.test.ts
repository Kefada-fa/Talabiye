import { test } from "node:test";
import assert from "node:assert/strict";
import { creditFactor, exchangeBlock, exchangeMoney, exchangeOpen, exchangeUntil, lineCredit, totalsView } from "../lib/orders/exchange";

const done = { restaurant: false, method: "delivery", stage: "delivered", status: "paid", tableRound: false, finishedAt: "2026-12-10T10:00:00Z", days: 3 };

test("exchange: who can be exchanged (same rules as order_exchange)", () => {
  assert.equal(exchangeBlock(done, new Date("2026-12-12T10:00:00Z")), null);
  assert.equal(exchangeBlock(done, new Date("2026-12-13T10:00:01Z")), "late");
  assert.equal(exchangeBlock({ ...done, days: null }, new Date("2027-12-01T00:00:00Z")), null); // no limit
  assert.equal(exchangeBlock({ ...done, restaurant: true }), "restaurant");
  assert.equal(exchangeBlock({ ...done, stage: "in_transit" }), "locked");
  assert.equal(exchangeBlock({ ...done, stage: "returned" }), "locked");
  assert.equal(exchangeBlock({ ...done, status: "cancelled" }), "locked");
  assert.equal(exchangeBlock({ ...done, stage: "picked_up", method: "pickup", status: "pending" }, new Date("2026-12-11T00:00:00Z")), null);
  assert.equal(exchangeUntil(null, 3), null);
  assert.equal(exchangeBlock({ ...done, openExchange: "KF-0020" }, new Date("2026-12-11T00:00:00Z")), "open");
});

test("exchange: one at a time — open until delivered / picked up AND paid, or cancelled", () => {
  assert.equal(exchangeOpen({ status: "pending", stage: "confirmed" }), true);
  assert.equal(exchangeOpen({ status: "pending", stage: "delivered" }), true); // cash still with the company
  assert.equal(exchangeOpen({ status: "paid", stage: "delivered" }), false);
  assert.equal(exchangeOpen({ status: "paid", stage: "picked_up" }), false);
  assert.equal(exchangeOpen({ status: "cancelled", stage: null }), false);
  assert.equal(exchangeOpen({ status: "paid", stage: "returned" }), false);
});

test("exchange: credit = what was really paid", () => {
  const f = creditFactor({ subtotal: 50, discount: 5, tvaAdded: 0 });
  assert.equal(lineCredit(25, 1, f), 22.5);
  assert.equal(lineCredit(25, 1, creditFactor({ subtotal: 25, discount: 0, tvaAdded: 2.75 })), 27.75);
  assert.equal(creditFactor({ subtotal: 0, discount: 0, tvaAdded: 0 }), 0);
});

test("exchange: money — pays the difference, or a refund (the fee comes off first)", () => {
  assert.deepEqual(exchangeMoney(25, 25, 0), { discount: 25, fee: 0, pays: 0, refund: 0 });
  assert.deepEqual(exchangeMoney(25, 50, 4), { discount: 25, fee: 4, pays: 29, refund: 0 });
  assert.deepEqual(exchangeMoney(50, 25, 4), { discount: 25, fee: 0, pays: 0, refund: 21 });
  assert.deepEqual(exchangeMoney(27, 25, 4), { discount: 25, fee: 2, pays: 2, refund: 0 });
});

test("exchange: totals show the FULL credit and the typed fee (GLOD-0021: 18 − 19 + 3 = 2)", () => {
  // Stored: discount 18 (≤ items), delivery 2 (the credit paid $1 of the $3 fee).
  assert.deepEqual(totalsView({ exchangeOf: "GLOD-0020", exchangeCredit: 19, exchangeFee: 3, shopDiscount: 18, deliveryFee: 2 }), { credit: 19, discount: 0, fee: 3, free: false });
  // A normal order: its own discount + fee.
  assert.deepEqual(totalsView({ exchangeOf: null, exchangeCredit: null, exchangeFee: null, shopDiscount: 2, deliveryFee: 4 }), { credit: 0, discount: 2, fee: 4, free: false });
});

test("S12-1: a free order's line says Free order; nothing to pay", async () => {
  assert.equal(totalsView({ exchangeOf: null, exchangeCredit: null, exchangeFee: null, shopDiscount: 9, deliveryFee: 0, subtotal: 9, total: 0 }).free, true);
  assert.equal(totalsView({ exchangeOf: null, exchangeCredit: null, exchangeFee: null, shopDiscount: 2, deliveryFee: 4, subtotal: 9, total: 11 }).free, false);
  const { shopPaymentText } = await import("../lib/checkout/payment");
  assert.equal(shopPaymentText({ method: "delivery", payment: "cod", source: "whatsapp", total: 0 }), "Nothing to pay");
});
