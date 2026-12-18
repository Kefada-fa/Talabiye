import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeSearch } from "../lib/i18n/search";
import { customersHref, isFiltered, readCustomerFilters, rpcFilters, CUSTOMER_SOURCES } from "../lib/customers/filters";

// The SAME cases as the database test "customers: search ignores Arabic letter variants…" (private.search_norm).
test("search normalizer = private.search_norm (same cases)", () => {
  assert.equal(normalizeSearch("  أحمد  إبراهيم "), "احمد ابراهيم");
  assert.equal(normalizeSearch("مدرسة"), "مدرسه");
  assert.equal(normalizeSearch("مُصطفى"), "مصطفي");
  assert.equal(normalizeSearch("Élodie ÇA"), "elodie ca");
  assert.equal(normalizeSearch("٠٣ ١٢٣"), "03 123");
  assert.equal(normalizeSearch("رؤى"), "روي");
});

test("customer filters: read from the address, unknown values ignored", () => {
  const f = readCustomerFilters({ q: "  rana ", ready: "1", kind: "returning", quiet: "0", refused: "1", area: "Hamra", source: "exchange", sort: "spent", pages: "3" });
  assert.equal(f.q, "rana");
  assert.equal(f.ready, true);
  assert.equal(f.kind, "returning");
  assert.equal(f.quiet, false);
  assert.equal(f.refused, true);
  assert.equal(f.area, "Hamra");
  assert.equal(f.source, null); // an exchange is never "how they ordered"
  assert.equal(f.sort, "spent");
  assert.equal(f.pages, 3);
  assert.equal(readCustomerFilters({ kind: "vip", sort: "x", pages: "999" }).kind, null);
  assert.equal(readCustomerFilters({ sort: "x" }).sort, "last");
  assert.equal(readCustomerFilters({ pages: "999" }).pages, 40);
  assert.ok(!CUSTOMER_SOURCES.includes("exchange" as never));
});

test("customer filters: address round trip + what the database gets", () => {
  const f = readCustomerFilters({ q: "70 123", kind: "new", source: "instagram", sort: "orders" });
  assert.equal(customersHref(f), "/dashboard/customers?q=70+123&kind=new&source=instagram&sort=orders");
  assert.deepEqual(readCustomerFilters(Object.fromEntries(new URL(customersHref(f, 2), "http://x").searchParams)), { ...f, pages: 2 });
  assert.deepEqual(rpcFilters(f), { kind: "new", source: "instagram" });
  assert.equal(isFiltered(f), true);
  assert.equal(isFiltered(readCustomerFilters({ sort: "spent" })), false);
  assert.equal(customersHref(readCustomerFilters({})), "/dashboard/customers");
});

import { customersCsv } from "../lib/customers/csv";
import type { ExportRow } from "../lib/customers/data";

const row = (o: Partial<ExportRow> = {}): ExportRow => ({
  id: "x", name: "نادين", phone: "+96170111013", email: "nadine@example.com", area: "Hamra", lang: "ar", orders: 3, spent: 64.5,
  lastAt: "2026-12-10T10:00:00Z", firstAt: "2026-11-01T21:30:00Z", sources: ["website", "whatsapp"], refusedHere: 0, refusedElsewhere: 1,
  stamps: 4, points: 120, ready: 1, hasAccount: true, blocked: false, phones: ["+96170111013", "+96103123456"], note: "=SUM(A1) VIP", ...o,
});
const lines = (csv: string) => csv.replace(/^﻿/, "").trim().split("\r\n");

test("customers CSV: every phone, Lebanon dates, formulas made harmless, BOM for Excel", () => {
  const csv = customersCsv([row()], { contact: true, loyalty: { kind: "points", perCard: 0 } });
  assert.ok(csv.startsWith("﻿"));
  const [head, first] = lines(csv);
  assert.match(head, /"Phone","Email"/);
  assert.match(head, /"Points","Rewards ready"/);
  assert.doesNotMatch(head, /Stamps/);
  assert.match(first, /^"نادين",/);
  assert.match(first, /nadine@example\.com/);
  assert.match(first, /"64\.50","2026-11-01","2026-12-10","Website, WhatsApp","120","1","1","'=SUM\(A1\) VIP"$/);
  assert.match(first, / \/ /); // two phones, one cell
  assert.match(first, /," \+961 70 111 013 \/ /, "S14-1: international form, no ' in front");
});

test("customers CSV: without the contact right, NO phone / email columns at all", () => {
  const csv = customersCsv([row()], { contact: false, loyalty: { kind: "off", perCard: 0 } });
  const [head, first] = lines(csv);
  assert.doesNotMatch(head, /Phone|Email|Points|Stamps/);
  assert.doesNotMatch(first, /961|nadine/);
});

test("customers CSV: no email account = empty loyalty cells", () => {
  const [, first] = lines(customersCsv([row({ hasAccount: false })], { contact: true, loyalty: { kind: "stamps", perCard: 8 } }));
  assert.match(first, /"Website, WhatsApp","","","1",/);
});

import { orderErrorText } from "../lib/checkout/order-errors";

test("blocked customer: the checkout shows the neutral message (never the word blocked)", () => {
  const text = orderErrorText("customer_blocked", null);
  assert.equal(text, "We can't take this order online. Please contact the shop on WhatsApp.");
  assert.doesNotMatch(text ?? "", /block/i);
});
