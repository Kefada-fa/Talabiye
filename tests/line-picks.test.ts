import { test } from "node:test";
import assert from "node:assert/strict";
import { linePicks } from "../lib/restaurant/line-picks";

const G = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";
const S = "33333333-3333-4333-8333-333333333333";
const P = "44444444-4444-4444-8444-444444444444";

test("Order again: a meal deal + add-ons + leave out + note come back as the cart's picks", () => {
  const r = linePicks({
    addons: [{ group: "Sauce", name: "Garlic", price: 0, group_id: G, option_id: O }],
    removals: ["Onions"],
    kitchen_note: " well done ",
    deal_choices: [{ step: "Burger", item: "Classic", upgrade_price: 0, step_id: S, product_id: P }],
  });
  assert.deepEqual(r?.choices, { addons: [{ groupId: G, optionId: O }], removals: ["Onions"], note: "well done", deal: [{ stepId: S, productId: P }] });
  assert.deepEqual(r?.choiceLines, ["Burger: Classic", "Sauce: Garlic", "No Onions", "Note: well done"]);
});

test("Order again: a plain line has no picks; broken ids are skipped", () => {
  assert.equal(linePicks({ addons: [], removals: null, kitchen_note: null, deal_choices: null }), null);
  assert.equal(linePicks({ addons: [{ group: "X", name: "Y", group_id: "nope", option_id: O }] }), null);
});
