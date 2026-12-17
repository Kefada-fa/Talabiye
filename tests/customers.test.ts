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
