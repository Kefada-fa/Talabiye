import { test } from "node:test";
import assert from "node:assert/strict";
import { dateRange, filtersHref, invoiceState, isFinished, readFilters } from "../lib/orders/invoices";

test("invoices: finished orders only (same rule as invoices_find)", () => {
  assert.equal(isFinished({ stage: "delivered", status: "pending" }), true);
  assert.equal(isFinished({ stage: "picked_up", status: "paid" }), true);
  assert.equal(isFinished({ stage: "returned", status: "refused" }), true);
  assert.equal(isFinished({ stage: null, status: "cancelled" }), true);
  assert.equal(isFinished({ stage: "in_transit", status: "paid" }), false); // Whish paid, still on its way
  assert.equal(isFinished({ stage: "served", status: "paid", tableRound: true }), false);
});

test("invoices: one state each", () => {
  assert.equal(invoiceState({ stage: "delivered", status: "paid" }), "paid");
  assert.equal(invoiceState({ stage: "delivered", status: "pending" }), "unpaid");
  assert.equal(invoiceState({ stage: "returned", status: "paid" }), "returned");
  assert.equal(invoiceState({ stage: "returned", status: "refused" }), "returned");
  assert.equal(invoiceState({ stage: null, status: "cancelled" }), "cancelled");
  assert.equal(invoiceState({ stage: null, status: "refused" }), "refused");
});

test("invoices: date choices are Beirut days", () => {
  const now = new Date("2026-12-14T22:30:00Z"); // 00:30 on the 15th in Beirut
  assert.deepEqual(dateRange("today", now), { from: "2026-12-15", to: "2026-12-15" });
  assert.deepEqual(dateRange("7d", now), { from: "2026-12-09", to: "2026-12-15" });
  assert.deepEqual(dateRange("month", now), { from: "2026-12-01", to: "2026-12-15" });
  assert.deepEqual(dateRange("all", now), { from: null, to: null });
  assert.deepEqual(dateRange("custom", now, "2026-12-10", "2026-12-01"), { from: "2026-12-01", to: "2026-12-10" }); // swapped
  assert.deepEqual(dateRange("custom", now, "nope", null), { from: null, to: null });
});

test("invoices: the address is read safely and written back", () => {
  const f = readFilters({ q: "  rami ", state: "paid", source: "tiktok", range: "custom", from: "2026-12-01", to: "x", page: "3" });
  assert.deepEqual(f, { q: "rami", state: "paid", source: null, range: "custom", from: "2026-12-01", to: null, page: 3 });
  assert.equal(filtersHref(f, 2), "/dashboard/invoices?q=rami&state=paid&range=custom&from=2026-12-01&page=2");
  assert.equal(filtersHref(readFilters({})), "/dashboard/invoices");
});
