import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PLACED_MAX,
  PLACED_MAX_AGE,
  addPlaced,
  barOrders,
  keepPlaced,
  readPlaced,
  signPlaced,
  type PlacedOrder,
  type PlacedState,
} from "../lib/storefront/placed-orders";

process.env.CHECKOUT_FORM_SECRET = "test-secret";

const SHOP = "11111111-1111-4111-8111-111111111111";
const OTHER_SHOP = "22222222-2222-4222-8222-222222222222";
const tok = (i: number) => i.toString(16).padStart(48, "0");
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const one = (i: number, at = NOW): PlacedOrder => ({ n: `GLOD-${String(i).padStart(4, "0")}`, k: tok(i), at });

test("placed orders: the cookie is signed — a good one reads back, an edited one reads as nothing", () => {
  const signed = signPlaced(SHOP, [one(1)], NOW)!;
  assert.deepEqual(readPlaced(signed, SHOP, NOW), [one(1)]);

  // Someone edits the body to add another person's order: the signature no longer matches.
  const [body, sig] = signed.split(".");
  const forged = Buffer.from(JSON.stringify({ s: SHOP, o: [one(1), one(99)] })).toString("base64url");
  assert.deepEqual(readPlaced(`${forged}.${sig}`, SHOP, NOW), []);
  assert.deepEqual(readPlaced(`${body}.x${sig.slice(1)}`, SHOP, NOW), []);
  assert.deepEqual(readPlaced(body, SHOP, NOW), []);
  assert.deepEqual(readPlaced("", SHOP, NOW), []);
  assert.deepEqual(readPlaced(undefined, SHOP, NOW), []);

  // Signed with another secret = nothing.
  process.env.CHECKOUT_FORM_SECRET = "another-secret";
  const otherKey = signPlaced(SHOP, [one(5)], NOW)!;
  process.env.CHECKOUT_FORM_SECRET = "test-secret";
  assert.deepEqual(readPlaced(otherKey, SHOP, NOW), []);
});

test("placed orders: a cookie from another shop shows nothing on this shop", () => {
  const signed = signPlaced(OTHER_SHOP, [one(1)], NOW)!;
  assert.deepEqual(readPlaced(signed, SHOP, NOW), []);
  assert.equal(signPlaced("not-a-shop", [one(1)], NOW), null);
});

test("placed orders: at most 5, newest first, no repeats", () => {
  let list: PlacedOrder[] = [];
  for (let i = 1; i <= 7; i++) list = addPlaced(list, { n: one(i).n, k: tok(i) }, NOW + i * 1000);
  assert.equal(list.length, PLACED_MAX);
  assert.deepEqual(list.map((o) => o.k), [7, 6, 5, 4, 3].map(tok));
  // The same order again moves to the top once.
  list = addPlaced(list, { n: one(4).n, k: tok(4) }, NOW + 9000);
  assert.deepEqual(list.map((o) => o.k), [4, 7, 6, 5, 3].map(tok));
  // Also when read back from a signed cookie.
  const read = readPlaced(signPlaced(SHOP, list, NOW + 9000), SHOP, NOW + 9000);
  assert.equal(read.length, 5);
});

test("placed orders: they expire after 30 days", () => {
  const signed = signPlaced(SHOP, [one(1, NOW), one(2, NOW - 10 * DAY)], NOW)!;
  assert.equal(readPlaced(signed, SHOP, NOW + 19 * DAY).length, 2);
  assert.deepEqual(readPlaced(signed, SHOP, NOW + 21 * DAY).map((o) => o.k), [tok(1)]);
  assert.deepEqual(readPlaced(signed, SHOP, NOW + PLACED_MAX_AGE * 1000 + 1), []);
  // Bad entries are dropped.
  assert.deepEqual(readPlaced(signPlaced(SHOP, [{ n: "<b>", k: "zz", at: NOW }], NOW), SHOP, NOW), []);
});

test("placed orders: the bar NEVER shows another browser's orders", () => {
  const mine = [one(1), one(2)];
  // The database answers with more orders than this browser has (e.g. same phone, another device).
  const states = new Map<string, PlacedState>([
    [tok(1), { status: "pending", stage: "confirmed", stageAt: null }],
    [tok(2), { status: "unconfirmed", stage: "new", stageAt: null }],
    [tok(3), { status: "pending", stage: "out_for_delivery", stageAt: null }],
  ]);
  const bar = barOrders(mine, states);
  assert.deepEqual(bar.map((o) => o.k), [tok(1), tok(2)]);
  assert.ok(!bar.some((o) => o.k === tok(3)));
  // A browser without the cookie shows nothing, whatever the database holds.
  assert.deepEqual(barOrders([], states), []);
  assert.deepEqual(barOrders(readPlaced(undefined, SHOP, NOW), states), []);
});

test("placed orders: finished orders leave the bar, and the list 24 h after they finished", () => {
  const list = [one(1), one(2), one(3), one(4), one(5)];
  const finishedAt = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
  const states = new Map<string, PlacedState>([
    [tok(1), { status: "pending", stage: "out_for_delivery", stageAt: null }],
    [tok(2), { status: "paid", stage: "delivered", stageAt: finishedAt }],
    [tok(3), { status: "cancelled", stage: null, stageAt: finishedAt }],
    [tok(4), { status: "pending", stage: "returned", stageAt: new Date(NOW - 25 * 60 * 60 * 1000).toISOString() }],
    // tok(5) unknown (deleted) → dropped
  ]);
  assert.deepEqual(barOrders(list, states).map((o) => o.k), [tok(1)]);
  assert.deepEqual(keepPlaced(list, states, NOW).map((o) => o.k), [tok(1), tok(2), tok(3)]);
  assert.deepEqual(keepPlaced(list, states, NOW + 23 * 60 * 60 * 1000).map((o) => o.k), [tok(1)]);
  // A paid (Whish) order still on its way stays on the bar.
  const paid = new Map<string, PlacedState>([[tok(1), { status: "paid", stage: "confirmed", stageAt: null }]]);
  assert.equal(barOrders([one(1)], paid).length, 1);
});
