import { test } from "node:test";
import assert from "node:assert/strict";
import { can, RIGHT_ACTIONS } from "../lib/backoffice/rights";
import { isOnlineOrder, isOrderSource, ORDER_SOURCES, PICKABLE_SOURCES, sourceLabel } from "../lib/orders/sources";
import { isPaymentMethod, PAYMENT_METHODS } from "../lib/checkout/payment";

test("rights: owners everything; staff not prices / discounts / delivery fees; nobody else nothing (= private.can)", () => {
  for (const a of RIGHT_ACTIONS) assert.equal(can("owner", a), true, a);
  assert.deepEqual(RIGHT_ACTIONS.filter((a) => !can("staff", a)), ["change_price", "give_discount", "change_delivery_fee", "invoice_settings_edit"]);
  for (const a of RIGHT_ACTIONS) {
    assert.equal(can(null, a), false);
    assert.equal(can("customer" as never, a), false);
  }
});

test("sources: online = website + table only; staff pick WhatsApp / Instagram / Phone / Other; every source has a label", () => {
  assert.deepEqual(ORDER_SOURCES.filter(isOnlineOrder), ["website", "table"]);
  assert.deepEqual([...PICKABLE_SOURCES], ["whatsapp", "instagram", "phone", "other"]);
  for (const s of ORDER_SOURCES) assert.ok(sourceLabel(s).length > 0, s);
  assert.equal(isOrderSource("manual"), false);
  assert.equal(isOrderSource("counter"), true);
});

test("payment methods: one list (no card yet)", () => {
  assert.deepEqual([...PAYMENT_METHODS], ["cod", "whish"]);
  assert.equal(isPaymentMethod("card"), false);
});
