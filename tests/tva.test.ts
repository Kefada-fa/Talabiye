import { test } from "node:test";
import assert from "node:assert/strict";
import { orderTva, tvaLabel, tvaPart, tvaValue } from "../lib/checkout/tva";
import { orderTypesNote, readOrderTypes } from "../lib/restaurant/order-type";
import { orderErrorText } from "../lib/checkout/order-errors";
import { validateTaxes } from "../lib/settings/validate";

const incl = { rate: 11, included: true, onDelivery: true, number: null };
const top = { rate: 11, included: false, onDelivery: true, number: null };

test("TVA part: included = amount × r ÷ (100 + r); on top = amount × r ÷ 100 (the same cases as the database)", () => {
  assert.equal(tvaPart(25, 11, true), 2.48);
  assert.equal(tvaPart(3, 11, true), 0.3);
  assert.equal(tvaPart(25, 11, false), 2.75);
  assert.equal(tvaPart(3, 11, false), 0.33);
  assert.equal(tvaPart(0, 11, false), 0);
  assert.equal(tvaPart(10, 0, false), 0, "rate 0 → no TVA");
});

test("TVA rounding: each line to the cent, half up, then added", () => {
  assert.equal(tvaPart(0.5, 11, false), 0.06, "5.5 cents → 6");
  assert.equal(tvaPart(1.5, 11, false), 0.17, "16.5 cents → 17");
  assert.equal(tvaPart(4.5, 11, false), 0.5, "49.5 cents → 50");
  // Two lines of $0.50 → 0.06 + 0.06 = 0.12 (not 0.11 on the $1 total)
  assert.deepEqual(orderTva(top, { lines: [{ total: 0.5, exempt: false }, { total: 0.5, exempt: false }] }), { amount: 0.12, items: 0.12, added: 0.12 });
});

test("TVA order: included (nothing added) vs on top (added to the total)", () => {
  assert.deepEqual(orderTva(incl, { lines: [{ total: 25, exempt: false }], delivery: 3 }), { amount: 2.78, items: 2.48, added: 0 });
  assert.deepEqual(orderTva(top, { lines: [{ total: 25, exempt: false }], delivery: 3 }), { amount: 3.08, items: 2.75, added: 3.08 });
});

test("TVA order: exempt items, delivery fee switch, gift wrap / service taxed", () => {
  assert.deepEqual(orderTva(top, { lines: [{ total: 25, exempt: true }], delivery: 3 }), { amount: 0.33, items: 0, added: 0.33 });
  assert.deepEqual(orderTva({ ...top, onDelivery: false }, { lines: [{ total: 25, exempt: false }], delivery: 3 }), { amount: 2.75, items: 2.75, added: 2.75 });
  assert.deepEqual(orderTva(top, { lines: [{ total: 10, exempt: false }], fees: [2] }), { amount: 1.32, items: 1.1, added: 1.32 });
  assert.equal(orderTva(null, { lines: [{ total: 10, exempt: false }] }), null, "TVA off");
});

test("TVA texts: 'TVA 11% (included) $2.78' / 'TVA 11% +$3.08'", () => {
  assert.equal(`${tvaLabel(11, true)} ${tvaValue(2.78, true)}`, "TVA 11% (included) $2.78");
  assert.equal(`${tvaLabel(11, false)} ${tvaValue(3.08, false)}`, "TVA 11% +$3.08");
  assert.equal(tvaLabel(5.5, false), "TVA 5.5%");
});

test("Taxes form: rate 0–30, TVA number short and plain", () => {
  assert.deepEqual(validateTaxes({ tvaOn: true, tvaRate: "11", tvaIncluded: true, tvaOnDelivery: true, tvaNumber: "" }).errors, {});
  assert.ok(validateTaxes({ tvaRate: "31" }).errors.tvaRate);
  assert.ok(validateTaxes({ tvaRate: "abc" }).errors.tvaRate);
  assert.equal(validateTaxes({ tvaRate: "5,5" }).value.tva_rate, 5.5);
  assert.ok(validateTaxes({ tvaRate: "11", tvaNumber: "<b>x</b>" }).errors.tvaNumber);
  assert.equal(validateTaxes({ tvaRate: "11" }).value.tva_on, false, "off by default");
});

test("Available for: notes only when the item has fewer types than the shop offers", () => {
  const shop = ["delivery", "pickup"] as const;
  assert.equal(orderTypesNote({ orderTypes: ["delivery"] }, [...shop]), "Delivery only");
  assert.equal(orderTypesNote({ orderTypes: ["delivery", "pickup", "dine_in"] }, [...shop]), null);
  assert.equal(orderTypesNote({ orderTypes: ["delivery", "dine_in"] }, ["delivery", "pickup", "dine_in"]), "Delivery & Dine-in only");
  assert.equal(orderTypesNote({ orderTypes: ["pickup"] }, ["delivery"]), null, "a shop with one type never shows notes");
  assert.deepEqual(readOrderTypes(["pickup", "boat"]), ["pickup"]);
  assert.deepEqual(readOrderTypes(null), ["delivery", "pickup", "dine_in"], "unknown = all");
});

test("Available for: place_order's refusal reads well", () => {
  assert.equal(
    orderErrorText("item_not_for_type", JSON.stringify({ item: "Kunafa Box", type: "pickup" })),
    "Kunafa Box isn't available for Pickup. Remove it or choose another way to get your order.",
  );
});
