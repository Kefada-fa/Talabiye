import { test } from "node:test";
import assert from "node:assert/strict";
import { beirutDay, beirutTime, orderSlots, orderTiming, slotGrid } from "../lib/restaurant/slots";
import { availWhen } from "../lib/restaurant/menu";
import { specialItems } from "../lib/restaurant/dish";
import { orderErrorText } from "../lib/checkout/order-errors";
import { DEFAULT_RESTAURANT } from "../lib/restaurant/settings";
import type { Hours } from "../lib/storefront/hours";
import type { StoreProduct } from "../lib/storefront/types";

// Monday 7 Dec 2026, 12:00 in Lebanon (UTC+2).
const NOON = Date.parse("2026-12-07T10:00:00Z");
const at = (iso: string) => Date.parse(iso); // with +02:00
const lunchDinner: Hours = {
  mon: { open: true, from: "12:00", to: "15:00", from2: "18:00", to2: "01:00" },
  tue: { open: true, from: "12:00", to: "15:00" },
};

test("slots: every 30 min from each range start, last one before closing, not before the lead", () => {
  const s = orderSlots(lunchDinner, 30, NOON + 15 * 60_000, 0, NOON).map(beirutTime);
  assert.deepEqual(s.slice(0, 5), ["12:30", "13:00", "13:30", "14:00", "14:30"], "12:00 is too soon (15 min lead)");
  assert.ok(!s.includes("15:00"), "closing time is not a slot");
  assert.ok(s.includes("18:00") && s.includes("23:30"));
  assert.ok(!s.includes("00:30"), "after midnight = tomorrow, outside 'today only'");
});

test("slots: a range past midnight belongs to the next day; days ahead are limited", () => {
  const s = orderSlots(lunchDinner, 60, NOON, 1, NOON);
  const late = s.filter((x) => beirutTime(x) === "00:00");
  assert.equal(late.length, 1);
  assert.equal(beirutDay(late[0]), "2026-12-08", "Monday's 00:00 slot is on Tuesday");
  assert.ok(s.every((x) => beirutDay(x) <= "2026-12-08"));
  assert.ok(s.some((x) => beirutDay(x) === "2026-12-08" && beirutTime(x) === "14:00"), "Tuesday lunch");
});

test("slot grid: Today / Tomorrow, full slots marked, lead = prep from + busy", () => {
  const g = slotGrid(lunchDinner, { slotMinutes: 30, prepMin: 45, busyMinutes: 15, busyUntil: "2026-12-07T13:00:00Z" }, 1,
    [{ day: "2026-12-07", slot: "13:30" }], NOON);
  assert.equal(g[0].label, "Today");
  assert.equal(g[0].times[0].value, "13:00", "12:00 + 45 + 15 busy");
  assert.equal(g[0].times.find((t) => t.value === "13:30")?.full, true);
  assert.equal(g[1].label, "Tomorrow");
});

test("timing: closed + 'no ordering' = nothing; closed + 'later' = slots only", () => {
  const night = at("2026-12-07T16:00:00+02:00"); // between the ranges
  const base = { ...DEFAULT_RESTAURANT, restaurantOn: true, hoursOrderingOn: true };
  assert.deepEqual(orderTiming(lunchDinner, { ...base, closedMode: "none" }, night), { asap: false, later: false, timing: true });
  assert.deepEqual(orderTiming(lunchDinner, { ...base, closedMode: "later" }, night), { asap: false, later: true, timing: true });
  assert.deepEqual(orderTiming(lunchDinner, { ...base, closedMode: "none", laterOn: true }, NOON), { asap: true, later: true, timing: true });
  assert.deepEqual(orderTiming(null, { ...DEFAULT_RESTAURANT, restaurantOn: true }, NOON), { asap: true, later: false, timing: false });
});

test("item hours text: still to come today, or tomorrow once passed", () => {
  const h = { from: "07:00", to: "11:00", mode: "show" as const };
  assert.deepEqual(availWhen(h, at("2026-12-07T06:00:00+02:00")), { when: "today", from: "7:00", to: "11:00" });
  assert.equal(availWhen(h, at("2026-12-07T19:00:00+02:00")).when, "tomorrow");
  assert.equal(availWhen({ from: "22:00", to: "02:00", mode: "show" }, at("2026-12-07T19:00:00+02:00")).when, "today", "a late window is still to come");
});

test("order errors: codes become the customer's words", () => {
  assert.equal(orderErrorText("addon_required", '{"item": "Burger", "group": "Sauce"}'), "Burger: please choose Sauce.");
  assert.equal(orderErrorText("item_not_now", '{"item": "Foul", "from": "07:00", "to": "11:30"}'), "Foul can only be ordered 7:00–11:30.");
  assert.match(orderErrorText("closed_now", '{"opens": "2026-12-08T10:00:00Z", "later": true}') ?? "", /we open .* Choose a time/);
  assert.equal(orderErrorText("something_else", null), null);
});

test("specials: deals + items on sale, not hidden, max 10, menu order", () => {
  const p = (n: number, over: Partial<StoreProduct>): StoreProduct => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, name: `I${n}`, description: null, price: 5, salePrice: null, saleEndsAt: null,
    photos: [], photoFocus: [], code: null, brand: null, weight: null, expiryDate: null, stock: null, optionTypes: [], variants: [],
    collection: null, categories: [], createdAt: "2026-01-01T00:00:00Z", newMode: "auto", isNew: false, translations: null, details: [],
    inTheBox: [], badge: null, related: { mode: "none", ids: [] }, sizeGuide: null, video: null, kind: "item", sortOrder: n,
    leaveOut: [], kitchenNoteOn: false, dishBadges: [], spicy: 0, calories: null, serves: null, soldOutUntil: null, avail: null, goesWith: [], orderTypes: ["delivery", "pickup", "dine_in"], tvaExempt: false, ...over,
  });
  const items = [p(2, { salePrice: 4 }), p(1, {}), p(3, { salePrice: 4, soldOutUntil: "2030-01-01T00:00:00Z" }), p(0, { salePrice: 3 })];
  assert.deepEqual(specialItems(items, items, null, NOON).map((x) => x.name), ["I0", "I2"], "sold out left out, menu order");
});
