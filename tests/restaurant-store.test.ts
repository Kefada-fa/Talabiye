import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addonsTotal, choiceProblems, choicesTotal, dealTotal, groupsFor, hasChoices, lineKey, missingDealSteps, NO_CHOICES, pickDeal,
  readChoices, toggleAddon, type LineChoices, type StoreAddonGroup, type StoreDealStep, type StoreMenu,
} from "../lib/restaurant/choices";
import { canPickInDeal, dealComplete, dishState, visibleDishes } from "../lib/restaurant/dish";
import { freshenCart, type CartLine } from "../lib/cart/fresh";
import { DEFAULT_RESTAURANT } from "../lib/restaurant/settings";
import type { StoreProduct } from "../lib/storefront/types";

// Monday 7 Dec 2026, 12:00 in Lebanon (UTC+2).
const NOW = Date.parse("2026-12-07T10:00:00Z");
const LATER = "2026-12-08T10:00:00Z";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const item = (n: number, over: Partial<StoreProduct> = {}): StoreProduct => ({
  id: id(n), name: `Item ${n}`, description: null, price: 5, salePrice: null, saleEndsAt: null, photos: [], photoFocus: [],
  code: null, brand: null, weight: null, expiryDate: null, stock: null, optionTypes: [], variants: [], collection: null, categories: [],
  createdAt: "2026-01-01T00:00:00Z", newMode: "auto", isNew: false, translations: null, details: [], inTheBox: [], badge: null,
  related: { mode: "none", ids: [] }, sizeGuide: null, video: null, kind: "item", sortOrder: 0, leaveOut: [], kitchenNoteOn: false,
  dishBadges: [], spicy: 0, calories: null, serves: null, soldOutUntil: null, avail: null, goesWith: [], orderTypes: ["delivery", "pickup", "dine_in"], tvaExempt: false, ...over,
});

const bread: StoreAddonGroup = {
  id: id(101), name: { en: "Bread" }, required: true, min: 1, max: 1,
  options: [{ id: id(1011), name: { en: "Saj" }, price: 0, soldOutUntil: null }, { id: id(1012), name: { en: "Kaak" }, price: 0.5, soldOutUntil: null }],
};
const extras: StoreAddonGroup = {
  id: id(102), name: { en: "Extras" }, required: false, min: 0, max: 2,
  options: [
    { id: id(1021), name: { en: "Cheese" }, price: 1, soldOutUntil: null },
    { id: id(1022), name: { en: "Bacon" }, price: 2, soldOutUntil: LATER },
    { id: id(1023), name: { en: "Egg" }, price: 1.25, soldOutUntil: null },
  ],
};
const steps: StoreDealStep[] = [
  { id: id(201), name: { en: "Burger" }, items: [{ productId: id(1), upgrade: 0 }, { productId: id(2), upgrade: 1.5 }] },
  { id: id(202), name: { en: "Drink" }, items: [{ productId: id(3), upgrade: 0 }] },
];
const menu = (over: Partial<StoreMenu["settings"]> = {}): StoreMenu => ({
  settings: { ...DEFAULT_RESTAURANT, restaurantOn: true, addonsOn: true, dealsOn: true, ...over },
  groups: { [bread.id]: bread, [extras.id]: extras },
  itemGroups: { [id(1)]: [bread.id, extras.id] },
  deals: { [id(9)]: steps },
  categories: [],
});

test("add-ons: groups only when the shop has add-ons on; prices add up in cents", () => {
  assert.equal(groupsFor(id(1), menu()).length, 2);
  assert.equal(groupsFor(id(1), menu({ addonsOn: false })).length, 0);
  assert.equal(groupsFor(id(1), null).length, 0);
  assert.equal(addonsTotal([bread, extras], [{ groupId: bread.id, optionId: id(1012) }, { groupId: extras.id, optionId: id(1023) }]), 1.75);
  assert.equal(addonsTotal([extras], [{ groupId: extras.id, optionId: id(9999) }]), 0, "unknown option adds nothing");
});

test("add-ons: required, min, max, sold out, unknown", () => {
  const g = [bread, extras];
  assert.deepEqual(choiceProblems(g, NO_CHOICES, NOW), [{ kind: "required", groupId: bread.id }]);
  const ok: LineChoices = { ...NO_CHOICES, addons: [{ groupId: bread.id, optionId: id(1011) }] };
  assert.deepEqual(choiceProblems(g, ok, NOW), []);
  const sold = { ...ok, addons: [...ok.addons, { groupId: extras.id, optionId: id(1022) }] };
  assert.deepEqual(choiceProblems(g, sold, NOW), [{ kind: "soldOut", groupId: extras.id, optionId: id(1022) }]);
  assert.deepEqual(choiceProblems(g, sold, Date.parse(LATER) + 1), [], "back after sold_out_until");
  const three = { ...ok, addons: [...ok.addons, ...[1021, 1022, 1023].map((n) => ({ groupId: extras.id, optionId: id(n) }))] };
  assert.ok(choiceProblems(g, three, Date.parse(LATER) + 1).some((p) => p.kind === "max"));
  assert.ok(choiceProblems(g, { ...ok, addons: [...ok.addons, { groupId: id(555), optionId: id(556) }] }, NOW).some((p) => p.kind === "unknown"));
  const two = { required: true, min: 2, max: 3, id: id(103), name: { en: "Sauces" }, options: extras.options };
  assert.deepEqual(choiceProblems([two], { ...NO_CHOICES, addons: [{ groupId: two.id, optionId: id(1021) }] }, NOW), [{ kind: "min", groupId: two.id, min: 2 }]);
});

test("add-ons: tapping swaps in one-choice groups, stops at the max, skips sold out", () => {
  let p = toggleAddon(bread, [], id(1011), NOW);
  p = toggleAddon(bread, p, id(1012), NOW);
  assert.deepEqual(p, [{ groupId: bread.id, optionId: id(1012) }], "swapped");
  assert.deepEqual(toggleAddon(bread, p, id(1012), NOW), [], "tap again = off");
  let e = toggleAddon(extras, [], id(1021), NOW);
  e = toggleAddon(extras, e, id(1022), NOW);
  assert.equal(e.length, 1, "Bacon is sold out today");
  e = toggleAddon(extras, e, id(1023), NOW);
  assert.equal(toggleAddon(extras, [...e, { groupId: bread.id, optionId: id(1011) }], id(1022), Date.parse(LATER) + 1).length, 3, "max 2 in Extras (+ the bread)");
});

test("meal deals: upgrades, missing steps, picks replace", () => {
  let picks = pickDeal([], steps[0].id, id(1));
  picks = pickDeal(picks, steps[0].id, id(2));
  assert.equal(picks.length, 1);
  assert.equal(dealTotal(steps, picks), 1.5);
  assert.deepEqual(missingDealSteps(steps, picks, () => true).map((s) => s.id), [steps[1].id]);
  assert.deepEqual(missingDealSteps(steps, picks, (pid) => pid !== id(2)).map((s) => s.id), [steps[0].id, steps[1].id], "a sold-out pick doesn't count");
  assert.equal(choicesTotal([extras], steps, { ...NO_CHOICES, deal: picks, addons: [{ groupId: extras.id, optionId: id(1021) }] }), 2.5);
});

test("cart lines: same picks in any order = one line; other picks = another line", () => {
  const a: LineChoices = { addons: [{ groupId: "g", optionId: "1" }, { groupId: "g", optionId: "2" }], removals: ["Onions", "Garlic"], note: " ", deal: [] };
  const b: LineChoices = { addons: [{ groupId: "g", optionId: "2" }, { groupId: "g", optionId: "1" }], removals: ["Garlic", "Onions"], note: "", deal: [] };
  assert.equal(lineKey("p", null, a), lineKey("p", null, b));
  assert.notEqual(lineKey("p", null, a), lineKey("p", null, { ...a, removals: ["Onions"] }));
  assert.equal(lineKey("p", "v", NO_CHOICES), "p:v", "no picks = the old key (old carts keep working)");
  assert.equal(hasChoices({ ...NO_CHOICES, note: "  " }), false);
});

test("readChoices: only clean shapes from the browser", () => {
  assert.equal(readChoices(null), null);
  assert.equal(readChoices({ addons: [{ groupId: "x", optionId: "y" }] }), null, "ids must be uuids");
  const r = readChoices({ addons: [{ groupId: id(1), optionId: id(2) }], removals: ["a".repeat(99), 5], note: "n".repeat(500), deal: "nope" });
  assert.equal(r?.addons.length, 1);
  assert.deepEqual(r?.removals, ["a".repeat(40)]);
  assert.equal(r?.note.length, 140);
  assert.deepEqual(r?.deal, []);
});

test("dish state: sold out today, hours (hide / show), deals complete or hidden", () => {
  const all = [item(1), item(2, { soldOutUntil: LATER }), item(3), item(9, { kind: "deal" })];
  assert.equal(dishState(all[0], menu(), all, NOW), "ok");
  assert.equal(dishState(all[1], menu(), all, NOW), "soldOut");
  assert.equal(dishState(item(4, { avail: { from: "07:00", to: "11:00", mode: "hide" } }), menu(), all, NOW), "hidden");
  assert.equal(dishState(item(4, { avail: { from: "07:00", to: "11:00", mode: "show" } }), menu(), all, NOW), "later");
  assert.equal(dishState(item(4, { avail: { from: "11:00", to: "15:00", mode: "hide" } }), menu(), all, NOW), "ok");
  assert.equal(dishState(all[3], menu(), all, NOW), "ok", "every step has a pickable item");
  assert.equal(dishState(all[3], menu({ dealsOn: false }), all, NOW), "hidden");
  assert.equal(dishState(all[3], null, all, NOW), "hidden");
  const noDrink = [item(1), item(2), item(3, { soldOutUntil: LATER }), item(9, { kind: "deal" })];
  assert.equal(dealComplete(steps, noDrink, NOW), false, "the only drink is sold out");
  assert.equal(canPickInDeal(item(5, { kind: "deal" }), NOW), false, "a deal can't be inside a deal");
  assert.deepEqual(visibleDishes([...noDrink, item(4, { avail: { from: "07:00", to: "11:00", mode: "hide" } })], menu(), NOW).map((p) => p.id), [id(1), id(2), id(3)]);
});

test("fresh cart: re-prices picks, drops sold-out today / broken picks / missing required choice", () => {
  const all = [item(1), item(2), item(3), item(9, { kind: "deal", price: 10 })];
  const line = (over: Partial<CartLine>): CartLine => ({ productId: id(1), variantId: null, name: "x", optionText: null, unitPrice: 5, listPrice: 5, quantity: 1, maxQuantity: 99, imageUrl: null, ...over });
  const withBread: LineChoices = { ...NO_CHOICES, addons: [{ groupId: bread.id, optionId: id(1012) }, { groupId: extras.id, optionId: id(1021) }] };
  const r = freshenCart([line({ choices: withBread, unitPrice: 6 })], all, 20, menu(), NOW);
  assert.equal(r.lines[0].unitPrice, 6.5, "5 + Kaak 0.50 + Cheese 1");
  assert.equal(r.changes[0]?.kind, "price");
  assert.equal(freshenCart([line({})], all, 20, menu(), NOW).changes[0]?.kind, "gone", "Bread is required now");
  assert.equal(freshenCart([line({})], [item(1, { soldOutUntil: LATER })], 20, null, NOW).changes[0]?.kind, "gone", "sold out today");
  const deal: LineChoices = { ...NO_CHOICES, deal: [{ stepId: steps[0].id, productId: id(2) }, { stepId: steps[1].id, productId: id(3) }] };
  assert.equal(freshenCart([line({ productId: id(9), choices: deal, unitPrice: 11.5 })], all, 20, menu(), NOW).lines[0]?.unitPrice, 11.5);
  assert.equal(freshenCart([line({ productId: id(9), choices: deal })], all, 20, menu({ dealsOn: false }), NOW).changes[0]?.kind, "gone");
  assert.equal(freshenCart([line({ productId: id(9), choices: { ...deal, deal: deal.deal.slice(0, 1) } })], all, 20, menu(), NOW).changes[0]?.kind, "gone", "a step without a pick");
  // Other shops: nothing changes.
  assert.deepEqual(freshenCart([line({})], [item(1)], 20).changes, []);
});
