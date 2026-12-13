import { test } from "node:test";
import assert from "node:assert/strict";
import { progressText, readCustomers, readHistory, rewardLabel, rewardsMessage } from "../lib/loyalty/customers";

const row = {
  id: "a1", email: "rami@example.com", name: "Rami Khoury", phone: "+96170123456", language: "ar",
  stamps: 5, points: 0, ready: 2, ready_value: 7.5,
  ready_labels: [{ kind: "free_item", item: "Fries", option: null, value: null, name: null, expires_at: null }, { kind: "amount", value: 5 }],
  last_order_at: "2026-12-10T10:00:00Z", orders: 4,
};

test("customers list: rows are read with safe defaults", () => {
  const d = readCustomers({ kind: "stamps", per_card: 8, customers: [row, { id: "a2", email: "x@example.com" }] });
  assert.equal(d.kind, "stamps");
  assert.equal(d.customers[0].lang, "ar");
  assert.equal(d.customers[0].rewards.length, 2);
  assert.equal(d.customers[1].name, null);
  assert.equal(d.customers[1].lang, "en");
  assert.equal(d.customers[1].ready, 0);
  assert.equal(readCustomers(null).kind, "off");
});

test("customers list: labels and progress", () => {
  assert.equal(rewardLabel({ kind: "free_item", value: null, item: "Fries", option: "Large", name: null }), "Free Fries (Large)");
  assert.equal(rewardLabel({ kind: "amount", value: 5, item: null, option: null, name: null }), "$5 off");
  assert.equal(rewardLabel({ kind: "percent", value: 10, item: null, option: null, name: null }, "ar"), "خصم 10%");
  assert.equal(progressText({ stamps: 5, points: 0 }, "stamps", 8), "5 of 8 stamps");
  assert.equal(progressText({ stamps: 0, points: 1 }, "points", 8), "1 point");
  assert.equal(progressText({ stamps: 0, points: 0 }, "off", 8), null);
});

test("WhatsApp message: ready rewards first, in the customer's language, ends with the My account link", () => {
  const c = readCustomers({ kind: "stamps", per_card: 8, customers: [row] }).customers[0];
  const p = { shop: "Menu Bites", kind: "stamps" as const, perCard: 8, link: "https://menu.example.com/account" };
  const ar = rewardsMessage(c, p);
  assert.ok(ar.startsWith("مرحباً Rami Khoury!"));
  assert.ok(ar.includes("2 مكافآت جاهزة"));
  assert.ok(ar.includes("Fries مجاناً"));
  assert.ok(ar.endsWith(p.link));
  const en = rewardsMessage({ ...c, lang: "en", name: null }, p);
  assert.equal(en, "Hi! You have 2 rewards ready at Menu Bites: Free Fries, $5 off. Use them on your next order: https://menu.example.com/account");
  const one = rewardsMessage({ ...c, lang: "en", rewards: c.rewards.slice(0, 1) }, p);
  assert.ok(one.includes("You have a reward ready at Menu Bites: Free Fries. Use it on your next order"));
  const progress = rewardsMessage({ ...c, lang: "en", rewards: [] }, p);
  assert.equal(progress, "Hi Rami Khoury! You have 5 of 8 stamps at Menu Bites — 3 more for your reward: https://menu.example.com/account");
  const pts = rewardsMessage({ ...c, lang: "en", rewards: [], points: 120 }, { ...p, kind: "points" });
  assert.ok(pts.includes("You have 120 points at Menu Bites:"));
});

test("history: lines and rewards", () => {
  const h = readHistory({
    lines: [{ at: "2026-12-10T10:00:00Z", kind: "adjust", unit: "stamp", qty: 3, balance: 4, reason: "Missed", by: "Sara", order: null, table: false }],
    rewards: [{ at: "2026-12-10T10:00:00Z", kind: "amount", value: 5, state: "used", source: "card", used_amount: 5, order: "MENU-0003" }],
  });
  assert.equal(h.lines[0].reason, "Missed");
  assert.equal(h.lines[0].unit, "stamp");
  assert.equal(h.rewards[0].usedAmount, 5);
  assert.deepEqual(readHistory(undefined), { lines: [], rewards: [] });
});
