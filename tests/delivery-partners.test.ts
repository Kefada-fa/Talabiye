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
  assert.equal(csvCell("-3.00"), '"-3.00"'); // a plain number (you owe the company)
  assert.equal(csvCell("-3+1"), `"'-3+1"`);
  const out = toCsv([["a", 1], ["ب", "x,y"]]);
  assert.ok(out.startsWith("﻿"));
  assert.equal(out.slice(1), '"a","1"\r\n"ب","x,y"\r\n');
});

test("delivery lists: names needed, no duplicates, driver phones = Lebanese mobiles", () => {
  const ok = validatePartners("driver", [{ id: null, name: " Karim ", phone: "70 111 222", note: "", active: true }]);
  assert.deepEqual(ok, { value: [{ id: null, name: "Karim", phone: "+96170111222", note: null, active: true, fee_delivery: null, fee_return: null }] });
  assert.ok("error" in validatePartners("driver", [{ name: "Tony", phone: "01 234 567" }])); // landline
  assert.ok("error" in validatePartners("company", [{ name: "" }]));
  assert.ok("error" in validatePartners("company", [{ name: "A" }, { name: "a" }]));
  assert.ok("error" in validatePartners("company", [{ name: "<b>x</b>" }]));
  assert.ok("error" in validatePartners("company", [{ name: "X", phone: "call me" }]));
  assert.ok("value" in validatePartners("company", [{ name: "City Express", phone: "01 555 100" }]));
  assert.ok("error" in validatePartners("company", Array.from({ length: 21 }, (_, i) => ({ name: `C${i}` }))));
  // fees (companies): empty = null, numbers kept, bad ones refused; drivers never have fees
  const fee = validatePartners("company", [{ name: "X", feeDelivery: "3", feeReturn: "" }]);
  assert.ok("value" in fee && fee.value[0].fee_delivery === 3 && fee.value[0].fee_return === null);
  assert.ok("error" in validatePartners("company", [{ name: "X", feeDelivery: "-1" }]));
  assert.ok("error" in validatePartners("company", [{ name: "X", feeReturn: "2000" }]));
  const d = validatePartners("driver", [{ name: "K", feeDelivery: "3" }]);
  assert.ok("value" in d && d.value[0].fee_delivery === null);
  // a made-up id is dropped (the database also checks ids belong to the shop)
  const r = validatePartners("company", [{ id: "not-a-uuid", name: "X" }]);
  assert.ok("value" in r && r.value[0].id === null);
});

import { canReturn, countsAsRefusal, restockDefault, returnOutcome } from "../lib/orders/returns";
import { messagesFor, type MsgOrder } from "../lib/orders/messages";

test("returns: back in stock ticked except for damaged; refused at the door + no answer are refusals", () => {
  assert.equal(restockDefault("refused_door"), true);
  assert.equal(restockDefault("no_answer"), true);
  assert.equal(restockDefault("damaged"), false);
  assert.equal(countsAsRefusal("refused_door"), true);
  assert.equal(countsAsRefusal("no_answer"), true);
  assert.equal(countsAsRefusal("wrong_address"), false);
  assert.equal(countsAsRefusal("damaged"), false);
  assert.equal(countsAsRefusal("other"), false);
});

test("returns: a paid order stays paid with a refund owed; an unpaid one keeps a paid deposit", () => {
  assert.deepEqual(returnOutcome({ status: "paid", total: 45, deposit: { status: "none", amount: 0 } }, "refused_door"),
    { status: "paid", refundOwed: 45, depositKept: null });
  assert.deepEqual(returnOutcome({ status: "pending", total: 45, deposit: { status: "paid", amount: 5 } }, "refused_door"),
    { status: "refused", refundOwed: null, depositKept: 5 });
  assert.deepEqual(returnOutcome({ status: "pending", total: 45, deposit: { status: "requested", amount: 5 } }, "no_answer"),
    { status: "refused", refundOwed: null, depositKept: null });
  assert.deepEqual(returnOutcome({ status: "pending", total: 45, deposit: { status: "paid", amount: 5 } }, "wrong_address"),
    { status: "cancelled", refundOwed: null, depositKept: 5 });
});

test("returns: only delivery orders on their way / delivered and not closed", () => {
  assert.equal(canReturn({ method: "delivery", stage: "in_transit", status: "pending" }), true);
  assert.equal(canReturn({ method: "delivery", stage: "delivered", status: "paid" }), true);
  assert.equal(canReturn({ method: "delivery", stage: "ready", status: "pending" }), false);
  assert.equal(canReturn({ method: "pickup", stage: "picked_up", status: "paid" }), false);
  assert.equal(canReturn({ method: "delivery", stage: "returned", status: "refused" }), false);
});

test("returns: a returned paid order never offers 'Ask for a review'", () => {
  const o: MsgOrder = { number: "GL-1", name: "Z", phone: "+96170111013", lang: "en", stage: "returned", status: "paid", method: "delivery",
    total: 10, whish: null, deposit: { status: "none", amount: 0 } };
  assert.deepEqual(messagesFor(o, true), []);
});
