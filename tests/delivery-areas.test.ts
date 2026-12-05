import { test } from "node:test";
import assert from "node:assert/strict";
import { areaDelivery, freeDeliveryHint, freeOverFor, orderMinimum } from "../lib/storefront/areas";
import { etaText, prepRange } from "../lib/restaurant/slots";
import { dineInAllowed } from "../lib/restaurant/order-type";
import { paymentHint, paymentText } from "../lib/checkout/payment";
import { cleanPin, googleMapsLink } from "../lib/maps/config";
import { validateDelivery } from "../lib/settings/validate";

const shopFree = { freeDeliveryOn: true, freeDeliveryAbove: 30 };
const shopNoFree = { freeDeliveryOn: false, freeDeliveryAbove: null };
const hamra = { fee: 2, freeOver: 40, minOrder: null };
const verdun = { fee: 3.5, freeOver: null, minOrder: 60 };

test("areas: the area's fee; its own 'free over' beats the shop's free delivery", () => {
  assert.deepEqual(areaDelivery(shopFree, hamra, 35), { fee: 2, free: false }, "shop's $30 doesn't apply: Hamra has its own $40");
  assert.deepEqual(areaDelivery(shopFree, hamra, 40), { fee: 0, free: true });
  assert.equal(freeOverFor(shopFree, hamra), 40);
});

test("areas: without its own 'free over', the shop's setting applies (or none)", () => {
  assert.deepEqual(areaDelivery(shopFree, verdun, 30), { fee: 0, free: true });
  assert.deepEqual(areaDelivery(shopNoFree, verdun, 500), { fee: 3.5, free: false });
  assert.equal(freeOverFor(shopFree, null), 30, "no area chosen yet: the shop's amount");
  assert.equal(freeOverFor(shopNoFree, verdun), null);
});

test("areas: minimum order = the HIGHER of the shop's and the area's", () => {
  assert.equal(orderMinimum(30, verdun), 60);
  assert.equal(orderMinimum(70, verdun), 70);
  assert.equal(orderMinimum(null, hamra), null);
  assert.equal(orderMinimum(15, null), 15);
});

test("areas form: names and fees checked; at least one shown area", () => {
  const base = { deliveryOn: true, pickupOn: false, where: "areas" as const, mode: "fixed" as const, fixedFee: "", fees: {}, freeOn: false, freeAbove: "", deliveryNote: "", pickupNote: "", areasWhatsappOn: true };
  const area = (o: object) => ({ id: null, name: "Hamra", fee: "2", minOrder: "", freeOver: "", extraMinutes: "", visible: true, ...o });
  assert.deepEqual(validateDelivery({ ...base, areas: [area({})] }, []).errors, {});
  const r = validateDelivery({ ...base, areas: [area({ name: "", fee: "-1" }), area({ name: "<b>x", extraMinutes: "999" })] }, []);
  assert.ok(r.errors["area:0:name"] && r.errors["area:0:fee"] && r.errors["area:1:name"] && r.errors["area:1:extraMinutes"]);
  assert.ok(validateDelivery({ ...base, areas: [area({ visible: false })] }, []).errors.areas, "only hidden areas");
  const ok = validateDelivery({ ...base, areas: [area({ minOrder: "15", freeOver: "25", extraMinutes: "10" })] }, []);
  assert.equal(ok.value.p_delivery_mode, "areas");
  assert.deepEqual(ok.value.p_areas[0], { id: null, name: { en: "Hamra" }, fee: 2, min_order: 15, free_over: 25, extra_minutes: 10, visible: true });
});

test("dine-in: never on the normal page without a table link, unless the owner allows it", () => {
  const on = { restaurantOn: true, dineInOn: true, dineInNoQr: false };
  assert.equal(dineInAllowed(on), false, "default: table QR only");
  assert.equal(dineInAllowed(on, true), true, "from a table link (10b+)");
  assert.equal(dineInAllowed({ ...on, dineInNoQr: true }), true, "Allow dine-in without a table QR");
  assert.equal(dineInAllowed({ ...on, dineInOn: false, dineInNoQr: true }), false);
});

test("payment words fit the order type; dine-in never says cash on delivery", () => {
  assert.equal(paymentText("delivery"), "Cash on delivery");
  assert.equal(paymentText("pickup"), "Cash on pickup");
  assert.match(paymentText("dine_in"), /Pay at your table/);
  assert.doesNotMatch(paymentText("dine_in", "whish"), /delivery/i);
  assert.match(paymentText("pickup", "whish"), /Whish/);
  assert.doesNotMatch(paymentHint("dine_in"), /delivery/i);
});

test("map pin: inside Lebanon only, rounded; Google Maps link", () => {
  assert.deepEqual(cleanPin({ lat: 33.8961234, lng: 35.4821099 }), { lat: 33.89612, lng: 35.48211 });
  assert.equal(cleanPin({ lat: 48.85, lng: 2.35 }), null, "Paris");
  assert.equal(cleanPin({ lat: 33.9, lng: null }), null);
  assert.equal(googleMapsLink({ lat: 33.9, lng: 35.5 }), "https://www.google.com/maps?q=33.9,35.5");
});

test("free-delivery line: follows the chosen area, else the shop's, else hidden", () => {
  const o = (x: Partial<Parameters<typeof freeDeliveryHint>[1]>) => ({ method: "delivery", ownAreas: true, area: null, subtotal: 10, ...x });
  assert.equal(freeDeliveryHint(shopFree, o({})), null, "own areas, none chosen yet → hidden");
  assert.equal(freeDeliveryHint(shopFree, o({ area: hamra })), 40, "the area's own amount wins");
  assert.equal(freeDeliveryHint(shopFree, o({ area: verdun })), 30, "no own amount → the shop's");
  assert.equal(freeDeliveryHint(shopNoFree, o({ area: verdun })), null, "neither → hidden");
  assert.equal(freeDeliveryHint(shopFree, o({ area: hamra, subtotal: 40 })), null, "already free → hidden");
  assert.equal(freeDeliveryHint(shopFree, o({ area: hamra, method: "pickup" })), null, "pickup → hidden");
  assert.equal(freeDeliveryHint(shopFree, o({ ownAreas: false })), 30, "governorate shops: the shop's setting");
  assert.equal(freeDeliveryHint(shopNoFree, o({ ownAreas: false })), null);
});

test("ETA: one helper — prep + busy (+ area minutes for delivery); words by order type", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const base = { prepMin: 15 as number | null, prepMax: 25 as number | null, busyMinutes: 0, busyUntil: null as string | null };
  const prep = prepRange(base, now);
  assert.deepEqual(prep, { min: 15, max: 25 });
  assert.equal(etaText(prep, "pickup"), "Ready in 15–25 min");
  assert.equal(etaText(prep, "dine_in", 10), "Ready in 15–25 min", "area minutes only for delivery");
  assert.equal(etaText(prep, "delivery"), "Arrives in about 15–25 min");
  assert.equal(etaText(prep, "delivery", 10), "Arrives in about 25–35 min", "Verdun +10");
  const busy = prepRange({ ...base, busyMinutes: 15, busyUntil: "2026-12-05T13:00:00Z" }, now);
  assert.equal(etaText(busy, "delivery", 10), "Arrives in about 40–50 min", "busy + area");
  assert.deepEqual(prepRange({ ...base, busyMinutes: 15, busyUntil: "2026-12-05T11:00:00Z" }, now), { min: 15, max: 25 }, "busy ended");
  assert.equal(etaText(prepRange({ ...base, prepMin: null, prepMax: null }, now), "delivery", 10), null, "no prep time → nothing");
});
