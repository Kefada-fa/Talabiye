import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPhoneInput, soldOutChoices } from "../lib/storefront/back-in-stock";
import { backInStockEmail, backInStockMessage } from "../lib/stock/waits";
import type { StoreProduct, StoreVariant } from "../lib/storefront/types";

const prod = (over: Partial<StoreProduct>): StoreProduct => ({
  id: "p1", name: "Summer Dress", description: null, price: 20, salePrice: null, saleEndsAt: null,
  photos: [], photoFocus: [], code: null, brand: null, weight: null, expiryDate: null, stock: null, sizeGuide: null,
  optionTypes: [], variants: [], collection: null, categories: [], createdAt: "2026-01-01T00:00:00Z",
  newMode: "auto", isNew: false, translations: null, details: [], inTheBox: [], badge: null,
  related: { mode: "none", ids: [] }, video: null, kind: "item", sortOrder: 0, leaveOut: [], kitchenNoteOn: false,
  dishBadges: [], spicy: 0, calories: null, serves: null, soldOutUntil: null, avail: null, goesWith: [], orderTypes: ["delivery", "pickup", "dine_in"], tvaExempt: false, ...over,
});
const colors = [{ id: "c", name: "Color", position: 1 as const, values: [
  { id: "coral", value: "Coral", swatch: "#ff7f50", photoIndex: null }, { id: "navy", value: "Navy", swatch: "#000080", photoIndex: null }] }];
const v = (id: string, value1Id: string, stock: number | null): StoreVariant => ({ id, value1Id, value2Id: null, label: id, stock, priceOverride: null });

test("back in stock: an item without options = one choice only when its COUNTED stock is 0", () => {
  assert.deepEqual(soldOutChoices(prod({ stock: 0 })), [{ variantId: null, label: null }]);
  assert.deepEqual(soldOutChoices(prod({ stock: 3 })), []);
  assert.deepEqual(soldOutChoices(prod({ stock: null })), [], "not counted = never sold out");
  assert.deepEqual(soldOutChoices(prod({ stock: 0, kind: "deal" })), [], "meal deals never");
});

test("back in stock: options = every sold-out option by its own name; all sold out → 'any' first", () => {
  assert.deepEqual(soldOutChoices(prod({ optionTypes: colors, variants: [v("a", "coral", 0), v("b", "navy", 4)] })),
    [{ variantId: "a", label: "Color: Coral" }]);
  assert.deepEqual(soldOutChoices(prod({ optionTypes: colors, variants: [v("a", "coral", 0), v("b", "navy", 0)] })),
    [{ variantId: null, label: null }, { variantId: "a", label: "Color: Coral" }, { variantId: "b", label: "Color: Navy" }]);
  assert.deepEqual(soldOutChoices(prod({ optionTypes: colors, variants: [v("a", "coral", null), v("b", "navy", 2)] })), []);
});

test("back in stock: the phone box keeps digits and + only", () => {
  assert.equal(cleanPhoneInput(" 70-123 456 "), "70123456");
  assert.equal(cleanPhoneInput("+961 70 123 456"), "+96170123456");
});

test("back in stock: WhatsApp message in the customer's language, first name only, link kept", () => {
  const en = backInStockMessage({ lang: "en", shop: "Glow", item: "Summer Dress", option: "Color: Coral", link: "https://glow.example/p/1", name: "Rana Khoury" });
  assert.equal(en, "Hi Rana! Good news from Glow: Summer Dress (Color: Coral) is back in stock. Order it here: https://glow.example/p/1");
  assert.match(backInStockMessage({ lang: "en", shop: "Glow", item: "Dress", option: null, link: "x" }), /^Hi! /);
  const ar = backInStockMessage({ lang: "ar", shop: "Glow", item: "Dress", option: null, link: "https://glow.example/p/1" });
  assert.match(ar, /رجع متوفّر/);
  assert.ok(ar.includes("⁨Glow⁩"), "Latin names isolated inside Arabic");
  assert.ok(ar.endsWith("https://glow.example/p/1"));
});

test("back in stock: the email is escaped, right-to-left in Arabic, with the order link", () => {
  const m = backInStockEmail({ lang: "en", shop: "A&B <Shop>", item: "Dress", option: null, link: "https://a.example/p/1" });
  assert.equal(m.subject, "Dress is back at A&B <Shop>");
  assert.ok(m.html.includes("A&amp;B &lt;Shop&gt;") && !m.html.includes("<Shop>"));
  assert.ok(m.html.includes('href="https://a.example/p/1"') && m.text.includes("https://a.example/p/1"));
  assert.equal(backInStockEmail({ lang: "ar", shop: "Glow", item: "Dress", option: null, link: "x" }).dir, "rtl");
});
