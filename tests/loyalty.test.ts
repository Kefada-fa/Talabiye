import { test } from "node:test";
import assert from "node:assert/strict";
import {
  earnBase, earnFor, money, pointsFor, programText, rewardText, saveWarnings, validateLoyalty,
  type LoyaltyForm, type LoyaltySettings,
} from "../lib/loyalty/rules";

const S: LoyaltySettings = {
  kind: "stamps", stampMin: 10, stampsPerCard: 8, cardRewardKind: "free_item", cardRewardValue: null,
  cardRewardProductId: "p1", cardRewardVariantId: null, cardRewardDays: 90, pointsPerUsd: 10,
  earnTypes: ["delivery", "pickup", "dine_in"], useTypes: ["delivery", "pickup", "dine_in"], expiryMonths: 12,
};

test("points math = the database (cents, rounded down, never below 0)", () => {
  assert.equal(pointsFor(25, 10), 250);
  assert.equal(pointsFor(19.99, 10), 199);
  assert.equal(pointsFor(0.1 + 0.2, 10), 3); // float noise doesn't lose a point
  assert.equal(pointsFor(12.345, 3), 37);
  assert.equal(pointsFor(0.05, 10), 0);
  assert.equal(earnBase(30, 5), 25);
  assert.equal(earnBase(10, 15), 0);
});

test("what a done order earns: type ticked, stamp minimum, points", () => {
  assert.deepEqual(earnFor(S, { method: "delivery", subtotal: 12, discount: 0 }), { unit: "stamp", qty: 1 });
  assert.deepEqual(earnFor(S, { method: "delivery", subtotal: 12, discount: 3 }), { skip: "below_min" });
  assert.deepEqual(earnFor({ ...S, earnTypes: ["delivery", "dine_in"] }, { method: "pickup", subtotal: 50, discount: 0 }), { skip: "type_off" });
  assert.deepEqual(earnFor({ ...S, kind: "points" }, { method: "pickup", subtotal: 25, discount: 2.5 }), { unit: "point", qty: 225 });
  assert.deepEqual(earnFor({ ...S, kind: "points" }, { method: "pickup", subtotal: 0.05, discount: 0 }), { skip: "zero" });
  assert.equal(earnFor({ ...S, kind: "off" }, { method: "pickup", subtotal: 25, discount: 0 }), null);
});

test("customer texts", () => {
  assert.equal(programText(S, "Mixed grill plate"), "Every order from $10 = 1 stamp. 8 stamps = a free Mixed grill plate.");
  assert.equal(programText({ ...S, stampMin: 0, cardRewardKind: "amount", cardRewardValue: 12.5 }), "Every order = 1 stamp. 8 stamps = $12.50 off.");
  assert.equal(programText({ ...S, cardRewardKind: "percent", cardRewardValue: 20 }), "Every order from $10 = 1 stamp. 8 stamps = 20% off.");
  assert.equal(programText({ ...S, kind: "points" }), "Every $1 = 10 points.");
  assert.equal(rewardText({ kind: "free_item", value: null, itemName: "Latte", option: "Large" }), "a free Latte (Large)");
  assert.equal(money(10), "$10");
  assert.equal(money(7.5), "$7.50");
});

const F: LoyaltyForm = {
  kind: "stamps", stampMin: "10", stampsPerCard: "8", cardRewardKind: "free_item", cardRewardValue: "",
  cardRewardProductId: "p1", cardRewardVariantId: "", cardRewardDays: "90", pointsPerUsd: "10",
  earnTypes: ["delivery", "pickup", "dine_in"], useTypes: ["delivery", "pickup"], expiryMonths: "12", rewards: [],
};
const ctx = { productIds: new Set(["p1"]), types: ["delivery", "pickup"] as ("delivery" | "pickup")[] };

test("validate: same rules as the server", () => {
  const ok = validateLoyalty(F, ctx);
  assert.deepEqual(ok.errors, {});
  // dine-in dropped for a shop without dine-in
  assert.deepEqual(ok.value?.settings.earn_types, ["delivery", "pickup"]);
  assert.equal(validateLoyalty({ ...F, cardRewardProductId: "other" }, ctx).errors.cardReward, "Choose the free item.");
  assert.equal(validateLoyalty({ ...F, earnTypes: ["dine_in"] }, ctx).errors.earnTypes, "Tick at least one kind of order that earns.");
  assert.ok(validateLoyalty({ ...F, stampsPerCard: "1" }, ctx).errors.stampsPerCard);
  assert.ok(validateLoyalty({ ...F, cardRewardKind: "percent", cardRewardValue: "120" }, ctx).errors.cardReward);
  assert.equal(validateLoyalty({ ...F, expiryMonths: "" }, ctx).value?.settings.expiry_months, null);
  const r = { key: "a", id: null, name: "Free dessert", kind: "amount" as const, value: "3", productId: "", variantId: "", cost: "", minOrder: "", active: true };
  assert.ok(validateLoyalty({ ...F, kind: "points", rewards: [r] }, ctx).errors["rewards.0"]);
  assert.deepEqual(validateLoyalty({ ...F, kind: "points", rewards: [{ ...r, cost: "300" }] }, ctx).errors, {});
});

test("warnings before saving: switching type / off, stamps per card", () => {
  assert.equal(saveWarnings({ kind: "off", stampsPerCard: "8" }, { kind: "stamps", stampsPerCard: "8" }).length, 0);
  assert.match(saveWarnings({ kind: "stamps", stampsPerCard: "8" }, { kind: "points", stampsPerCard: "8" })[0], /from Stamp card to Points/);
  assert.match(saveWarnings({ kind: "points", stampsPerCard: "8" }, { kind: "off", stampsPerCard: "8" })[0], /turning loyalty off/);
  assert.match(saveWarnings({ kind: "stamps", stampsPerCard: "8" }, { kind: "stamps", stampsPerCard: "6" })[0], /now need 6 stamps/);
});

test("Live panel line", async () => {
  const { loyaltyLine } = await import("../lib/loyalty/rules");
  assert.equal(loyaltyLine({ kind: "stamps", stamps: 7, perCard: 8, points: 0, ready: 1 }), "stamp card 7/8 · 1 reward ready");
  assert.equal(loyaltyLine({ kind: "points", stamps: 0, perCard: 8, points: 340, ready: 0 }), "340 points");
  assert.equal(loyaltyLine({ kind: "off", stamps: 3, perCard: 8, points: 0, ready: 2 }), "2 rewards ready");
});

test("reward amount = the database (free item, $ off up to the products, % off in cents)", async () => {
  const { rewardAmount } = await import("../lib/loyalty/reward");
  assert.equal(rewardAmount("free_item", null, 30, 12.5), 12.5);
  assert.equal(rewardAmount("free_item", null, 30, null), 0);
  assert.equal(rewardAmount("amount", 5, 25, null), 5);
  assert.equal(rewardAmount("amount", 40, 25, null), 25); // never below $0
  assert.equal(rewardAmount("percent", 10, 33.35, null), 3.34); // half up
  assert.equal(rewardAmount("percent", 100, 20, null), 20);
});

test("the discount is spread over the lines like the database (free line first, remainder on the biggest)", async () => {
  const { allocateDiscount } = await import("../lib/loyalty/reward");
  assert.deepEqual(allocateDiscount([25], 5, null), [5]);
  assert.deepEqual(allocateDiscount([10, 20], 3, null), [1, 2]);
  assert.deepEqual(allocateDiscount([10, 10, 10], 1, null), [0.33, 0.34, 0.33].map((x, i) => (i === 0 ? 0.34 : 0.33)));
  assert.deepEqual(allocateDiscount([12.5, 20], 12.5, { index: 0, share: 12.5 }), [12.5, 0]);
  const s = allocateDiscount([7.99, 3.01, 11], 2.5, null);
  assert.equal(Math.round(s.reduce((a, b) => a + b, 0) * 100) / 100, 2.5);
});

test("which rewards can be used (type, item in cart, sold out, points, minimum)", async () => {
  const { freeUnitIn, rewardBlock, rewardTitle } = await import("../lib/loyalty/reward");
  const o = {
    key: "w:1", pick: { wallet: "1" }, source: "card" as const, kind: "free_item" as const, value: null, productId: "p1", variantId: null,
    item: "Mixed grill plate", option: null, name: null, cost: null, minOrder: 0, expiresAt: null,
    itemState: "ok" as const, itemTypes: ["delivery", "pickup", "dine_in"] as ("delivery" | "pickup" | "dine_in")[], basePrice: 12.5,
  };
  const lines = [{ productId: "p1", variantId: null, unitPrice: 14, hasAddons: true }, { productId: "p2", variantId: null, unitPrice: 3, hasAddons: false }];
  assert.equal(freeUnitIn(o, lines), 14); // the add-ons are free too (Fries + Spicy mayo)
  assert.equal(freeUnitIn(o, lines.slice(1)), null);
  const ctx = { method: "delivery" as const, useTypes: ["delivery" as const], base: 17, points: 0, freeUnit: 12.5 };
  assert.equal(rewardBlock(o, ctx), null);
  assert.equal(rewardBlock(o, { ...ctx, method: "pickup" }), "type");
  assert.equal(rewardBlock(o, { ...ctx, freeUnit: null }), "not_in_cart");
  assert.equal(rewardBlock({ ...o, itemState: "sold_out" }, ctx), "sold_out");
  assert.equal(rewardBlock({ ...o, itemTypes: ["pickup"] }, ctx), "not_for_type");
  assert.equal(rewardBlock({ ...o, kind: "amount", value: 5, cost: 500 }, { ...ctx, points: 499 }), "points");
  assert.equal(rewardBlock({ ...o, kind: "amount", value: 5, minOrder: 20 }, ctx), "min");
  assert.equal(rewardTitle(o), "Free Mixed grill plate");
  assert.equal(rewardTitle({ ...o, kind: "percent", value: 10 }), "10% off");
  assert.equal(rewardTitle({ ...o, name: "Free dessert" }), "Free dessert");
});

test("the customer's WhatsApp message shows the reward and the FREE line", async () => {
  const { buildWhatsappMessage } = await import("../lib/checkout/whatsapp");
  const msg = buildWhatsappMessage({
    v: 2, slug: "s", shopName: "Beit", whatsapp: null, orderNumber: 1, displayNumber: "BZ-0001",
    items: [{ name: "Mixed grill plate", option: null, quantity: 1, lineTotal: 12.5, free: true }], moreItems: 0,
    subtotal: 12.5, deliveryFee: 2, freeDelivery: false, total: 2, customerName: "Rami", method: "delivery", place: "Hamra",
    paymentMethod: "cod", reward: { label: "Free Mixed grill plate", amount: 12.5 },
  });
  assert.match(msg, /Mixed grill plate — FREE \(reward\)/);
  assert.match(msg, /Reward: Free Mixed grill plate: −\$12\.50/);
});
