import { test } from "node:test";
import assert from "node:assert/strict";
import { addressLine, addressLines, uniqueParts } from "../lib/orders/address";
import { csvCell, toCsv } from "../lib/orders/csv";
import { validatePartners } from "../lib/orders/partners";

test("address: a city that is also the district / governorate shows once", () => {
  const o = { governorate: "Beirut", district: "Beirut", city: "Achrafieh", street: "Street 1" };
  assert.deepEqual(addressLines(o, "Floor"), ["Achrafieh, Beirut", "Street 1"]);
  assert.equal(addressLine(o, "Floor"), "Achrafieh, Beirut, Street 1");
});

test("address: case / spaces don't make a duplicate; the neighbourhood isn't repeated after the city", () => {
  const o = { area_name: "Hamra", city: " hamra ", neighbourhood: "HAMRA", street: "Bliss St", building: "Rose", floor: "4", apartment: "", details: "Blue door", landmark: null };
  assert.deepEqual(addressLines(o, "Floor"), ["Hamra", "Bliss St", "Rose, Floor 4", "Blue door"]);
  assert.deepEqual(uniqueParts(["a", "", null, "A", " b "]), ["a", "b"]);
});

test("CSV: quoted cells, quotes doubled, formulas made harmless, BOM for Excel", () => {
  assert.equal(csvCell('He said "hi"'), '"He said ""hi"""');
  assert.equal(csvCell("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
  assert.equal(csvCell("+961"), `"'+961"`);
  assert.equal(csvCell(null), '""');
  const out = toCsv([["a", 1], ["ب", "x,y"]]);
  assert.ok(out.startsWith("﻿"));
  assert.equal(out.slice(1), '"a","1"\r\n"ب","x,y"\r\n');
});

test("delivery lists: names needed, no duplicates, driver phones = Lebanese mobiles", () => {
  const ok = validatePartners("driver", [{ id: null, name: " Karim ", phone: "70 111 222", note: "", active: true }]);
  assert.deepEqual(ok, { value: [{ id: null, name: "Karim", phone: "+96170111222", note: null, active: true }] });
  assert.ok("error" in validatePartners("driver", [{ name: "Tony", phone: "01 234 567" }])); // landline
  assert.ok("error" in validatePartners("company", [{ name: "" }]));
  assert.ok("error" in validatePartners("company", [{ name: "A" }, { name: "a" }]));
  assert.ok("error" in validatePartners("company", [{ name: "<b>x</b>" }]));
  assert.ok("error" in validatePartners("company", [{ name: "X", phone: "call me" }]));
  assert.ok("value" in validatePartners("company", [{ name: "City Express", phone: "01 555 100" }]));
  assert.ok("error" in validatePartners("company", Array.from({ length: 21 }, (_, i) => ({ name: `C${i}` }))));
  // a made-up id is dropped (the database also checks ids belong to the shop)
  const r = validatePartners("company", [{ id: "not-a-uuid", name: "X" }]);
  assert.ok("value" in r && r.value[0].id === null);
});
