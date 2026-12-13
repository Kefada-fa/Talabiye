import { test } from "node:test";
import assert from "node:assert/strict";
import { activeListOwner, blockedOrders, listFee, listReach, matchArea, parseDeliveryPrices } from "../lib/delivery/price-lists";
import { parseRemembered } from "../lib/storefront/areas";

const hamra = { id: "a1", name: { en: "Hamra", ar: "الحمرا" }, fee: 3, minOrder: null, freeOver: null, extraMinutes: 0, visible: true };
const achrafieh = { id: "a2", name: { en: "Achrafieh" }, fee: 4, minOrder: null, freeOver: null, extraMinutes: 0, visible: true };

test("active list: own drivers → own; company / both → the active Main company", () => {
  assert.equal(activeListOwner("own", { id: "c1", active: true }), "own");
  assert.equal(activeListOwner("company", { id: "c1", active: true }), "c1");
  assert.equal(activeListOwner("both", { id: "c1", active: true }), "c1");
  assert.equal(activeListOwner("company", { id: "c1", active: false }), "own");
  assert.equal(activeListOwner("company", null), "own");
});

test("remembered area: by id, else by name in any language, else ask again", () => {
  const today = [{ ...hamra, id: "b1" }, { ...achrafieh, id: "b2" }]; // the Main company changed: new ids
  assert.equal(matchArea({ id: "b2", name: null }, today)?.id, "b2");
  assert.equal(matchArea({ id: "a1", name: "Hamra" }, today)?.id, "b1");
  assert.equal(matchArea({ id: "a1", name: " hamra " }, today)?.id, "b1");
  assert.equal(matchArea({ id: "a1", name: "الحمرا" }, today)?.id, "b1");
  assert.equal(matchArea({ id: "a1", name: "Jounieh" }, today), null);
  assert.equal(matchArea({ id: "a1", name: null }, today), null);
  assert.equal(matchArea(null, today), null);
});

test("remembered area storage: new JSON and older plain ids", () => {
  assert.deepEqual(parseRemembered(JSON.stringify({ id: "a1", name: "Hamra" })), { id: "a1", name: "Hamra" });
  assert.deepEqual(parseRemembered("a1"), { id: "a1", name: null });
  assert.equal(parseRemembered(null), null);
});

test("company fee from its list: area, governorate, fixed; no match = check fee", () => {
  const order = { areaId: "a1", areaName: "Hamra", governorate: "Beirut", deliveryFee: 0, courierFee: null };
  // free delivery for the customer: the company still charges its own fee
  assert.deepEqual(listFee({ mode: "areas", fixedFee: 0, fees: {}, areas: [hamra] }, order), { fee: 3, matched: true });
  // another company's list: matched by area name
  assert.deepEqual(listFee({ mode: "areas", fixedFee: 0, fees: {}, areas: [{ ...hamra, id: "x", fee: 5 }] }, order), { fee: 5, matched: true });
  assert.deepEqual(listFee({ mode: "governorate", fixedFee: 0, fees: { Beirut: 2 }, areas: [] }, order), { fee: 2, matched: true });
  assert.deepEqual(listFee({ mode: "fixed", fixedFee: 6, fees: {}, areas: [] }, order), { fee: 6, matched: true });
  // nothing matches → what the customer paid (courier fee included), "check fee"
  const paid = { ...order, deliveryFee: 0, courierFee: 4, governorate: "Akkar" };
  assert.deepEqual(listFee({ mode: "governorate", fixedFee: 0, fees: { Beirut: 2 }, areas: [] }, paid), { fee: 4, matched: false });
  assert.deepEqual(listFee({ mode: "areas", fixedFee: 0, fees: {}, areas: [achrafieh] }, order), { fee: 0, matched: false });
  assert.deepEqual(listFee(null, { ...order, deliveryFee: 3 }), { fee: 3, matched: false });
});

test("delivery_prices reply: only the customer values, bad data = null", () => {
  const p = parseDeliveryPrices({
    mode: "areas", fixed_fee: "0", free_on: true, free_above: "60", fees: { Beirut: "3", Akkar: null },
    areas: [{ id: "a1", name: { en: "Hamra" }, fee: "3", min_order: null, free_over: "40", extra_minutes: 10 }],
  });
  assert.ok(p);
  assert.equal(p.mode, "areas");
  assert.equal(p.freeAbove, 60);
  assert.deepEqual(p.fees, { Beirut: 3 });
  assert.deepEqual(p.areas[0], { id: "a1", name: { en: "Hamra" }, fee: 3, minOrder: null, freeOver: 40, extraMinutes: 10 });
  assert.equal(parseDeliveryPrices(null), null);
  assert.equal(parseDeliveryPrices({ mode: "weird" }), null);
});

test("coverage (listReach): same cases as private.list_reach", () => {
  const gov = { mode: "governorate" as const, govs: ["Beirut"], areas: [] };
  const areas = { mode: "areas" as const, govs: [], areas: [{ id: "a1", names: ["Hamra", "الحمرا"] }] }; // shown areas only
  const fixed = { mode: "fixed" as const, govs: [], areas: [] };
  const beirut = { governorate: "Beirut", areaId: null, areaName: null };
  const akkar = { governorate: "Akkar", areaId: null, areaName: null };
  assert.equal(listReach(fixed, akkar), "yes");
  assert.equal(listReach(gov, beirut), "yes");
  assert.equal(listReach(gov, akkar), "no");
  assert.equal(listReach(gov, { governorate: null, areaId: null, areaName: "Hamra" }), "unknown");
  assert.equal(listReach(areas, { governorate: null, areaId: "a1", areaName: null }), "yes");
  assert.equal(listReach(areas, { governorate: null, areaId: "zz", areaName: "الحمرا" }), "yes");
  assert.equal(listReach(areas, { governorate: null, areaId: "zz", areaName: "Jounieh" }), "no");
  assert.equal(listReach(areas, beirut), "unknown"); // an old governorate order: still goes, "check fee"
  assert.equal(listReach(null, akkar), "unknown");
  const orders = [
    { id: "1", number: "GLOD-0031", place: akkar },
    { id: "2", number: "GLOD-0032", place: beirut },
    { id: "3", number: "GLOD-0034", place: { governorate: "Nabatieh", areaId: null, areaName: null } },
  ];
  assert.deepEqual(blockedOrders(gov, orders), [
    { id: "1", number: "GLOD-0031", where: "Akkar" },
    { id: "3", number: "GLOD-0034", where: "Nabatieh" },
  ]);
  assert.deepEqual(blockedOrders(fixed, orders), []);
});
