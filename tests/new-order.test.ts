import { test } from "node:test";
import assert from "node:assert/strict";
import { addLine, belowMinimum, countByProduct, deliveryQuote, discountFor, itemsTotal, piecesOf, setQuantity, toItems, type NewLine } from "../lib/orders/new-order";
import type { DeliveryPrices } from "../lib/delivery/price-lists";

const line = (o: Partial<NewLine> = {}): NewLine => ({
  key: "a", productId: "p1", variantId: null, quantity: 1, unitPrice: 12.5, name: "Kunafa", optionText: null,
  choices: null, choiceLines: [], maxQuantity: 5, ...o,
});

test("lines: same key adds up, never above the stock; 0 removes", () => {
  let ls = addLine([], line({ quantity: 2 }));
  ls = addLine(ls, line({ quantity: 4 }));
  assert.equal(ls.length, 1);
  assert.equal(ls[0].quantity, 5);
  ls = addLine(ls, line({ key: "b", choices: { addons: [], removals: ["Nuts"], note: "", deal: [] } }));
  assert.equal(ls.length, 2);
  assert.deepEqual(countByProduct(ls), { p1: 6 });
  assert.equal(piecesOf(ls, "p1", null), 6);
  assert.equal(itemsTotal(ls), 75);
  assert.equal(setQuantity(ls, "a", 0).length, 1);
  assert.equal(setQuantity(ls, "a", 99)[0].quantity, 5);
});

test("discount: a % of the items, or a new total (items + delivery); never more than the items", () => {
  assert.deepEqual(discountFor(50, 3, { mode: "percent", value: "10" }), { amount: 5, percent: 10, total: 48, extra: 0, problem: null });
  assert.deepEqual(discountFor(50, 3, { mode: "total", value: "45" }), { amount: 8, percent: 16, total: 45, extra: 0, problem: null });
  assert.equal(discountFor(50, 3, { mode: "total", value: "2" }).problem, "tooBig");
  // A new total ABOVE the order: $7 more, only once the shop confirms (added to the item prices).
  assert.deepEqual(discountFor(50, 3, { mode: "total", value: "60" }), { amount: 0, percent: 0, total: 60, extra: 7, problem: "above" });
  assert.equal(discountFor(50, 3, { mode: "percent", value: "120" }).problem, "tooBig");
  assert.equal(discountFor(50, 3, { mode: "percent", value: "abc" }).problem, "number");
  assert.deepEqual(discountFor(50, 3, { mode: "none", value: "10" }), { amount: 0, percent: 0, total: 53, extra: 0, problem: null });
  // Cents stay exact: 33.33 % of $10.
  assert.equal(discountFor(10, 0, { mode: "percent", value: "33.33" }).amount, 3.33);
});

const gov: DeliveryPrices = { mode: "governorate", fixedFee: 0, freeOn: true, freeAbove: 60, fees: { Beirut: 3, "Mount Lebanon": 4 }, areas: [] };
const areas: DeliveryPrices = {
  mode: "areas", fixedFee: 0, freeOn: false, freeAbove: null, fees: {},
  areas: [{ id: "a1", name: { en: "Hamra" }, fee: 2, minOrder: 10, freeOver: 30, extraMinutes: 0 }],
};

test("delivery fee = the list customers pay; coverage; free delivery from the items", () => {
  assert.deepEqual(deliveryQuote(gov, { areaId: null, governorate: "Beirut" }, 20), { fee: 3, covered: true, free: false });
  assert.deepEqual(deliveryQuote(gov, { areaId: null, governorate: "Beirut" }, 60), { fee: 0, covered: true, free: true });
  assert.deepEqual(deliveryQuote(gov, { areaId: null, governorate: "Akkar" }, 20), { fee: null, covered: false, free: false });
  assert.deepEqual(deliveryQuote(gov, { areaId: null, governorate: null }, 20), { fee: null, covered: null, free: false });
  assert.deepEqual(deliveryQuote(areas, { areaId: "a1", governorate: null }, 31), { fee: 0, covered: true, free: true });
  assert.deepEqual(deliveryQuote(areas, { areaId: "a1", governorate: null }, 10), { fee: 2, covered: true, free: false });
  assert.deepEqual(deliveryQuote({ ...gov, mode: "fixed", fixedFee: 5 }, { areaId: null, governorate: null }, 10), { fee: 5, covered: true, free: false });
  assert.deepEqual(deliveryQuote(null, { areaId: null, governorate: "Beirut" }, 10), { fee: null, covered: null, free: false });
});

test("minimum order = a warning only; items sent with the price on screen + picks in the DB shape", () => {
  assert.equal(belowMinimum(15, 10), true);
  assert.equal(belowMinimum(15, 15), false);
  assert.equal(belowMinimum(null, 1), false);
  const items = toItems([line({ variantId: "v1", choices: { addons: [{ groupId: "g", optionId: "o" }], removals: [], note: " no ice ", deal: [] } })]);
  assert.deepEqual(items, [{ product_id: "p1", variant_id: "v1", quantity: 1, expected_price: 12.5,
    choices: { addons: [{ group_id: "g", option_id: "o" }], removals: [], note: "no ice", deal: [] } }]);
});

test("discount: a free order takes every item off (the screen also makes the delivery $0)", async () => {
  const { discountFor } = await import("../lib/orders/new-order");
  const r = discountFor(42.5, 0, { mode: "free", value: "" });
  assert.equal(r.amount, 42.5);
  assert.equal(r.total, 0);
  assert.equal(r.problem, null);
});
