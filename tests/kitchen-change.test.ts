import { test } from "node:test";
import assert from "node:assert/strict";
import { kitchenChangeText } from "../lib/restaurant/kitchen-text";

test("S12-1: the kitchen 'Changed' line keeps items only (old notes cleaned too)", () => {
  assert.equal(
    kitchenChangeText("Changed: Falafel Wrap: 1 → 2; Added 1 × Cola @ $2.00; Delivery fee $2.00 → $0.00; Total $8.00 → $12.00; Customer owes $4.00"),
    "Changed: Falafel Wrap: 1 → 2; Added 1 × Cola",
  );
  assert.equal(kitchenChangeText("Changed: 2 × Halloumi Manakeesh @ $4.00 · Moved to table T2"), "Changed: 2 × Halloumi Manakeesh · Moved to table T2");
  assert.equal(kitchenChangeText("Changed: Discount $0.00 → $2.00"), "");
});

test("S12-1: counter sales say how they were paid; change in $ and LBP", async () => {
  const { shopPaymentText, changeText } = await import("../lib/checkout/payment");
  assert.equal(shopPaymentText({ method: "pickup", payment: "cod", source: "counter" }), "Paid in cash at the counter");
  assert.equal(shopPaymentText({ method: "pickup", payment: "whish", source: "counter" }), "Paid by Whish");
  assert.equal(shopPaymentText({ method: "pickup", payment: "cod", source: "whatsapp" }), "Cash on pickup");
  assert.equal(changeText(2.17, 89500), "$2.17 or 194,000 LBP");
  assert.equal(changeText(2, null), "$2.00");
});

test("S12-2: the ticket says 'Changed' once", async () => {
  const { changedLine } = await import("../lib/restaurant/kitchen-text");
  assert.equal(changedLine("Changed", "Changed: Falafel Wrap: 1 → 2"), "Changed: Falafel Wrap: 1 → 2");
  assert.equal(changedLine("Changed", "Moved to table T2"), "Changed: Moved to table T2");
  assert.equal(changedLine("Changed", ""), "Changed");
});
