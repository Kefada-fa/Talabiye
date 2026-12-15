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
