import { test } from "node:test";
import assert from "node:assert/strict";
import { anyOptionWarning, cheapestVariant, loyaltyDate } from "../lib/loyalty/rules";
import { freeLineIn, freeUnitIn } from "../lib/loyalty/reward";

test("dates: the year only when it isn't this year (Lebanon time)", () => {
  const now = new Date("2026-12-14T10:00:00Z");
  assert.equal(loyaltyDate("2027-01-12T10:00:00Z", { now }), "Jan 12, 2027");
  assert.equal(loyaltyDate("2026-12-20T10:00:00Z", { now }), "Dec 20");
  // 31 Dec 23:30 UTC is already 1 Jan in Beirut.
  assert.equal(loyaltyDate("2026-12-31T23:30:00Z", { now }), "Jan 1, 2027");
  assert.equal(loyaltyDate("not a date", { now }), "");
});

const kunafa = {
  optionName: "Size",
  variants: [{ id: "L", label: "Large", price: 25 }, { id: "S", label: "Small", price: 12 }, { id: "M", label: "Medium", price: 18 }],
};

test("free item reward: the cheapest option by default; a warning only for Any option", () => {
  assert.equal(cheapestVariant(kunafa), "S");
  assert.equal(cheapestVariant({ variants: [] }), "");
  assert.equal(anyOptionWarning(kunafa, "S"), null);
  assert.equal(anyOptionWarning(kunafa, ""), "Customers can pick any size, up to $25. Choose one option to keep the reward at its price.");
  assert.equal(anyOptionWarning({ optionName: null, variants: [] }, ""), null);
});

test("free item reward for Small used on Large: covers Small's price, the customer pays the difference", () => {
  const reward = { productId: "k", variantId: "S", basePrice: 12, variantPrices: { L: 25, S: 12, M: 18 } };
  const large = { productId: "k", variantId: "L", unitPrice: 25, hasAddons: false };
  assert.equal(freeUnitIn(reward, [large]), 12);
  // + add-ons on the Large piece ($1.50) stay free: 12 + 1.5.
  assert.equal(freeUnitIn(reward, [{ ...large, unitPrice: 26.5, hasAddons: true }]), 13.5);
  // A Small line in the cart is used first (all free), even after a Large one.
  assert.deepEqual(freeLineIn(reward, [large, { productId: "k", variantId: "S", unitPrice: 12, hasAddons: false }]), { index: 1, amount: 12 });
  // A cheaper option than the reward's = all free.
  assert.equal(freeUnitIn({ ...reward, variantId: "M", basePrice: 18 }, [{ productId: "k", variantId: "S", unitPrice: 12, hasAddons: false }]), 12);
  // Any option = the whole piece.
  assert.equal(freeUnitIn({ ...reward, variantId: null }, [large]), 25);
  assert.equal(freeUnitIn(reward, [{ productId: "x", variantId: null, unitPrice: 5, hasAddons: false }]), null);
});
