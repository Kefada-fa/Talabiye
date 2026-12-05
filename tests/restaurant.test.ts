import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  hoursProblems, isOpenAt, isOpenNow, nextBeirutMidnight, nextOpening, openUntil, parseHours, dayText, beirutMoment, type Hours,
} from "../lib/storefront/hours";
import {
  addonGroupPayload, addonGroupProblems, availabilityView, availableAt, choiceRule, dealProblems, dealReady, dietaryFilters,
  DISH_BADGES, liveLinks, shortTime, soldOutNow, type AddonGroupForm,
} from "../lib/restaurant/menu";
import {
  applyPreset, busyNow, DEFAULT_RESTAURANT, FOOD_TYPES, readRestaurantSettings, RESTAURANT_PRESETS, restaurantProblems, restaurantRow,
} from "../lib/restaurant/settings";
import { SHOP_TYPES } from "../lib/storefront/shopTypes";

const at = (iso: string) => Date.parse(iso);
// Monday 7 Dec 2026; Lebanon = UTC+2 in winter. Lunch 12–15, dinner 18–01.
const MON: Hours = { mon: { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "01:00" } };

// ------------------------------------------------- hours (same cases as the database tests)
test("next opening: same answers as the database", () => {
  assert.equal(nextOpening(MON, at("2026-12-07T10:00:00+02:00")), at("2026-12-07T12:00:00+02:00"), "before lunch → 12:00");
  assert.equal(nextOpening(MON, at("2026-12-07T13:00:00+02:00")), at("2026-12-07T18:00:00+02:00"), "during lunch → 18:00");
  assert.equal(nextOpening(MON, at("2026-12-07T23:00:00+02:00")), at("2026-12-14T12:00:00+02:00"), "late → next Monday");
  assert.equal(nextOpening(null, at("2026-12-07T15:30:00+02:00")), at("2026-12-08T00:00:00+02:00"), "no hours → midnight");
  assert.equal(nextOpening({ mon: { open: false } }, at("2026-12-07T15:30:00+02:00")), at("2026-12-08T00:00:00+02:00"), "all closed → midnight");
  assert.equal(isOpenAt(MON, at("2026-12-08T00:30:00+02:00")), true, "Monday's late range after midnight");
  assert.equal(isOpenAt(MON, at("2026-12-07T16:00:00+02:00")), false, "between the ranges");
  assert.equal(isOpenAt(null, at("2026-12-07T16:00:00+02:00")), null);
  assert.equal(openUntil(MON, at("2026-12-07T19:00:00+02:00")), at("2026-12-08T01:00:00+02:00"), "busy ends at 01:00");
  assert.equal(openUntil(MON, at("2026-12-07T16:00:00+02:00")), at("2026-12-08T00:00:00+02:00"), "closed → midnight");
});

test("Lebanon summer time: midnight and offsets are right", () => {
  // July: UTC+3.
  assert.equal(nextBeirutMidnight(at("2026-07-10T15:00:00+03:00")), at("2026-07-11T00:00:00+03:00"));
  assert.equal(beirutMoment(2026, 7, 10, 12 * 60), at("2026-07-10T12:00:00+03:00"));
  // Clocks jump 00:00 → 01:00 on Sun 29 Mar 2026: midnight counts as 01:00 (like the database).
  assert.equal(nextBeirutMidnight(at("2026-03-28T20:00:00+02:00")), at("2026-03-28T22:00:00Z"));
});

test("hours: 2 ranges a day are read and checked like the database", () => {
  const h = parseHours({ mon: { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "01:00" }, tue: { open: true, from: "09:00", to: "17:00" } });
  assert.deepEqual(h?.mon, { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "01:00" });
  assert.equal(dayText(h!.mon!), "12:00–15:00, 18:00–01:00");
  assert.equal(dayText(h!.tue!), "09:00–17:00");
  assert.deepEqual(hoursProblems({ mon: { open: true, from: "12:00", to: "15:00", from2: "14:00", to2: "20:00" } }), { mon: "order" }, "overlap");
  assert.deepEqual(hoursProblems({ mon: { open: true, from: "20:00", to: "02:00", from2: "03:00", to2: "05:00" } }), { mon: "order" }, "range 1 past midnight");
  assert.deepEqual(hoursProblems({ mon: { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "18:00" } }), { mon: "same" });
  assert.deepEqual(hoursProblems({ mon: { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "" } }), { mon: "time" });
  assert.deepEqual(hoursProblems(MON), {});
  // A broken 2nd range read from old data is dropped, the 1st stays.
  assert.deepEqual(parseHours({ mon: { open: true, from: "12:00", to: "15:00", from2: "14:00", to2: "20:00" } })?.mon, { open: true, from: "12:00", to: "15:00" });
  // The database allows the same keys.
  const sql = readFileSync("supabase/migrations/20261206100000_restaurant_core.sql", "utf8");
  assert.match(sql, /k not in \('open', 'from', 'to', 'from2', 'to2'\)/);
});

test("open now chip keeps its old answers", () => {
  const h: Hours = { mon: { open: true, from: "09:00", to: "18:00" }, fri: { open: true, from: "18:00", to: "02:00" }, sun: { open: false } };
  assert.equal(isOpenNow(h, at("2026-12-07T10:00:00+02:00")), true);
  assert.equal(isOpenNow(h, at("2026-12-07T19:00:00+02:00")), false);
  assert.equal(isOpenNow(h, at("2026-12-05T01:00:00+02:00")), true, "Saturday 01:00 = Friday's late shift");
  assert.equal(isOpenNow(h, at("2026-12-08T10:00:00+02:00")), null, "Tuesday not given");
});

// ------------------------------------------------------------ menu rules
test("sold out today and available hours", () => {
  const now = at("2026-12-07T10:00:00+02:00");
  assert.equal(soldOutNow("2026-12-07T12:00:00+02:00", now), true);
  assert.equal(soldOutNow("2026-12-07T09:00:00+02:00", now), false, "back by itself");
  assert.equal(soldOutNow(null, now), false);
  const breakfast = { from: "07:00", to: "11:00", mode: "show" as const };
  assert.equal(availableAt(breakfast, now), true);
  assert.equal(availabilityView(breakfast, at("2026-12-07T12:00:00+02:00")), "later");
  assert.equal(availabilityView({ ...breakfast, mode: "hide" }, at("2026-12-07T12:00:00+02:00")), "hidden");
  assert.equal(availableAt({ from: "22:00", to: "02:00", mode: "hide" }, at("2026-12-07T01:00:00+02:00")), true, "past midnight");
  assert.equal(availableAt(null, now), true);
  assert.equal(shortTime("07:00"), "7:00");
});

test("dietary filters: only badges the shop uses, fixed order", () => {
  assert.deepEqual(dietaryFilters([{ dishBadges: ["halal", "nuts"] }, { dishBadges: ["vegan"] }]), ["vegan", "halal"]);
  assert.deepEqual(dietaryFilters([{ dishBadges: ["chefs_pick"] }]), []);
  const sql = readFileSync("supabase/migrations/20261206100000_restaurant_core.sql", "utf8");
  for (const b of DISH_BADGES) assert.ok(sql.includes(`'${b}'`), `database knows ${b}`);
});

test("Goes well with / Complete your meal: skip deleted, hidden and sold-out items", () => {
  const now = at("2026-12-07T10:00:00+02:00");
  const items = [
    { id: "a", isActive: true, soldOutUntil: null },
    { id: "b", isActive: false, soldOutUntil: null },
    { id: "c", isActive: true, soldOutUntil: "2026-12-07T12:00:00+02:00" },
    { id: "d", isActive: true, soldOutUntil: "2026-12-06T12:00:00+02:00" },
  ];
  assert.deepEqual(liveLinks(["x-deleted", "b", "c", "d", "a", "a"], items, now).map((i) => i.id), ["d", "a"]);
  assert.equal(liveLinks(["a", "d"], items, now, 1).length, 1);
});

const group = (over: Partial<AddonGroupForm> = {}): AddonGroupForm => ({
  id: null, name: "Extras", required: false, min: 0, max: 2,
  options: [{ id: null, name: "Cheese", price: "1" }, { id: null, name: "Bacon", price: "0" }], ...over,
});

test("add-on groups: same limits as the database", () => {
  assert.deepEqual(addonGroupProblems(group()), []);
  assert.deepEqual(addonGroupProblems(group({ name: " " })), ["name"]);
  assert.deepEqual(addonGroupProblems(group({ max: 3 })), ["max"], "up to more than the choices");
  assert.deepEqual(addonGroupProblems(group({ options: [] })), ["options", "max"]);
  assert.deepEqual(addonGroupProblems(group({ options: [{ id: null, name: "A", price: "-1" }, { id: null, name: "B", price: "1.999" }] })), ["price"]);
  assert.deepEqual(addonGroupProblems(group({ name: "<b>x</b>" })), ["html"]);
  assert.deepEqual(addonGroupProblems(group({ options: [{ id: null, name: "A", price: "1", cost: "x" }, { id: null, name: "B", price: "0" }] })), ["cost"]);
  assert.deepEqual(addonGroupProblems(group({ required: true, min: 2, max: 1 })), ["max"]);
  // Payload: English edited, other languages kept; costs only when asked.
  const names = new Map([["g1", { en: "Old", ar: "إضافات" }]]);
  const p = addonGroupPayload({ ...group(), id: "g1", options: [{ id: null, name: "Cheese", price: "1", cost: "0.4" }] }, names, false);
  assert.deepEqual(p.name, { en: "Extras", ar: "إضافات" });
  assert.equal("cost" in p.options[0], false, "staff payload has no cost");
  assert.equal(addonGroupPayload({ ...group(), options: [{ id: null, name: "Cheese", price: "1", cost: "0.4" }] }, names, true).options[0].cost, 0.4);
  assert.deepEqual(choiceRule({ required: true, min: 1, max: 1 }), { kind: "exactly", min: 1, max: 1 });
  assert.deepEqual(choiceRule({ required: false, min: 0, max: 3 }), { kind: "upTo", min: 0, max: 3 });
  assert.deepEqual(choiceRule({ required: true, min: 2, max: 4 }), { kind: "range", min: 2, max: 4 });
});

test("meal deals: 2–4 steps, items picked once, ready only when each step has a choice", () => {
  const step = (name: string, ids: string[]) => ({ name, items: ids.map((productId) => ({ productId, upgrade: "0" })) });
  assert.deepEqual(dealProblems([step("Burger", ["a"]), step("Drink", ["b", "c"])]), []);
  assert.deepEqual(dealProblems([step("Burger", ["a"])]), ["steps"]);
  assert.deepEqual(dealProblems([step("Burger", ["a", "a"]), step("Drink", ["b"])]), ["repeat"]);
  assert.deepEqual(dealProblems([step("", ["a"]), step("Drink", [])]), ["stepName", "items"]);
  assert.deepEqual(dealProblems([{ name: "A", items: [{ productId: "a", upgrade: "-2" }] }, step("B", ["b"])]), ["upgrade"]);
  assert.equal(dealReady([{ items: [{ soldOut: false, isActive: true }] }, { items: [{ soldOut: true, isActive: true }] }]), false, "a step with nothing to pick");
  assert.equal(dealReady([{ items: [{ soldOut: false, isActive: true }] }, { items: [{ soldOut: true, isActive: true }, { soldOut: false, isActive: true }] }]), true);
});

// --------------------------------------------------------------- settings
test("restaurant settings: defaults, presets and checks", () => {
  assert.deepEqual(readRestaurantSettings(null), DEFAULT_RESTAURANT);
  const s = readRestaurantSettings({ restaurant_on: true, slot_minutes: 45, prep_min: 10, prep_max: "20", busy_minutes: 15, busy_until: "2026-12-07T23:00:00Z", cart_upsell: ["a", 3] });
  assert.equal(s.slotMinutes, 30, "unknown slot size → 30");
  assert.equal(s.prepMax, 20);
  assert.deepEqual(s.cartUpsell, ["a"]);
  assert.equal(busyNow(s, at("2026-12-07T22:00:00Z")), 15);
  assert.equal(busyNow(s, at("2026-12-07T23:30:00Z")), 0, "busy ends at closing");
  for (const type of FOOD_TYPES) {
    const p = RESTAURANT_PRESETS[type];
    assert.equal(SHOP_TYPES[type].theme, "menu", `${type} suggests the Menu theme`);
    assert.equal(p.trackStock, false);
    assert.ok(p.categories.length >= 3);
    const f = applyPreset({ ...DEFAULT_RESTAURANT }, type);
    assert.equal(f.restaurantOn, true);
    assert.deepEqual(restaurantProblems(f), {}, `${type} preset is valid`);
  }
  const base = { ...DEFAULT_RESTAURANT };
  assert.deepEqual(restaurantProblems({ ...base, prepMin: 30, prepMax: 20 }), { prep: "prepOrder" });
  assert.deepEqual(restaurantProblems({ ...base, prepMin: 30, prepMax: null }), { prep: "prep" });
  assert.deepEqual(restaurantProblems({ ...base, slotMaxOrders: 0 }), { slotMaxOrders: "slotMax" });
  assert.deepEqual(restaurantProblems({ ...base, cartUpsell: ["1", "2", "3", "4", "5", "6", "7"] }), { cartUpsell: "upsellMax" });
  assert.deepEqual(restaurantRow({ ...base, cartUpsell: ["a", "a", "b"] }).cart_upsell, ["a", "b"]);
  assert.equal("busy_minutes" in restaurantRow(base), false, "busy is never saved by the settings form");
});

import { groupMenu, menuOrder } from "../lib/restaurant/menu-groups";

test("menu page: items under their first category, then No category, then Meal deals", () => {
  const cats = [{ id: "c1", name: "Mains" }, { id: "c2", name: "Drinks" }];
  const items = [
    { id: "cola", kind: "item" as const, categories: ["Drinks"] },
    { id: "combo", kind: "deal" as const, categories: ["Mains"] },
    { id: "burger", kind: "item" as const, categories: ["drinks", "Mains"] }, // first in the CATEGORY order = Mains
    { id: "bread", kind: "item" as const, categories: [] },
    { id: "old", kind: "item" as const, categories: ["Deleted list"] },
  ];
  const g = groupMenu(items, cats);
  assert.deepEqual(g.map((x) => [x.label, x.items.map((i) => i.id)]), [
    ["Mains", ["burger"]],
    ["Drinks", ["cola"]],
    ["No category", ["bread", "old"]],
    ["Meal deals", ["combo"]],
  ]);
  assert.deepEqual(menuOrder(g), ["burger", "cola", "bread", "old", "combo"], "every item once, in display order");
});
