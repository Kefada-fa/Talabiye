import { test } from "node:test";
import assert from "node:assert/strict";
import { chanceText, chanceTotal, pickPrize, resultText, validateGame, wheelAngle, type GameForm, type PrizeRow } from "../lib/loyalty/game";

const row = (p: Partial<PrizeRow>): PrizeRow => ({
  key: "k", id: null, label: "$2 off", kind: "amount", value: "2", productId: "", variantId: "", chance: "50", monthMax: "", active: true, ...p,
});
const form = (prizes: PrizeRow[], extra: Partial<GameForm> = {}): GameForm => ({
  kind: "wheel", types: ["delivery"], min: "0", days: "3", budget: "150", prizeDays: "30", prizeMin: "0", prizes, ...extra,
});
const ctx = { productIds: new Set(["p1"]), types: ["delivery", "pickup"] as ("delivery" | "pickup")[], loyaltyOn: true };

test("chances: only prizes that are on count, decimals add up exactly", () => {
  assert.equal(chanceTotal([row({ chance: "33.33" }), row({ chance: "33.33" }), row({ chance: "33.34" })]), 100);
  assert.equal(chanceTotal([row({ chance: "60" }), row({ chance: "40", active: false })]), 60);
  assert.deepEqual(chanceText(100), { ok: true, text: "✓ 100%" });
  assert.equal(chanceText(85).text, "Missing 15%");
  assert.equal(chanceText(110).text, "10% too much");
});

test("validate: chances must make 100 when the game is on", () => {
  assert.match(validateGame(form([row({ chance: "60" })]), ctx).errors.prizes ?? "", /60%/);
  assert.ok(validateGame(form([row({ chance: "60" }), row({ kind: "nothing", value: "", chance: "40" })]), ctx).value);
  // Off: saved as is (the list is kept for later).
  assert.ok(validateGame(form([row({ chance: "60" })], { kind: "off" }), ctx).value);
});

test("validate: prize rules (same as loyalty_save_game)", () => {
  const e = (p: Partial<PrizeRow>) => validateGame(form([row({ chance: "100", ...p })]), ctx).errors["prizes.0"];
  assert.ok(e({ label: "" }));
  assert.ok(e({ label: "<b>hi</b>" }));
  assert.ok(e({ kind: "percent", value: "120" }));
  assert.ok(e({ kind: "bonus", value: "1.5" }));
  assert.ok(e({ kind: "free_item", productId: "nope" }));
  assert.equal(e({ kind: "free_item", productId: "p1" }), undefined);
  assert.ok(e({ monthMax: "0" }));
  assert.ok(validateGame(form([row({ kind: "bonus", value: "2", chance: "100" })]), { ...ctx, loyaltyOn: false }).errors["prizes.0"]);
  assert.ok(validateGame(form([row({ chance: "100" })], { types: [] }), ctx).errors.types);
  assert.ok(validateGame(form([row({ chance: "100" })], { days: "31" }), ctx).errors.days);
});

test("validate: what is sent to the database", () => {
  const v = validateGame(form([row({ chance: "100", monthMax: "5" })], { budget: "", prizeDays: "" }), ctx).value!;
  assert.equal(v.game.budget, null);
  assert.equal(v.game.prize_days, null);
  assert.deepEqual(v.prizes[0], { id: null, label: { en: "$2 off" }, kind: "amount", value: 2, product_id: null, variant_id: null, chance: 100, month_max: 5, active: true });
});

test("pick (fixed rolls): walks the slices in order", () => {
  const prizes = [
    { id: "a", kind: "amount" as const, chance: 10, active: true },
    { id: "off", kind: "percent" as const, chance: 50, active: false }, // off: no slice
    { id: "b", kind: "percent" as const, chance: 20, active: true },
    { id: "n", kind: "nothing" as const, chance: 70, active: true },
  ];
  const all = () => true;
  assert.equal(pickPrize(prizes, 0, all).prize?.id, "a");
  assert.equal(pickPrize(prizes, 999, all).prize?.id, "a");
  assert.equal(pickPrize(prizes, 1000, all).prize?.id, "b");
  assert.equal(pickPrize(prizes, 2999, all).slice, 1);
  assert.equal(pickPrize(prizes, 3000, all).prize, null);
  assert.equal(pickPrize(prizes, 9999, all).slice, 2);
});

test("pick: a prize that can't come out gives Next time; the others keep their odds", () => {
  const prizes = [
    { id: "a", kind: "amount" as const, chance: 10, active: true },
    { id: "b", kind: "amount" as const, chance: 20, active: true },
    { id: "n", kind: "nothing" as const, chance: 70, active: true },
  ];
  const noA = (p: { id: string }) => p.id !== "a";
  assert.deepEqual(pickPrize(prizes, 500, noA), { prize: null, slice: 2 });
  // b still wins on exactly the same rolls as before (1000…2999), never more.
  let b = 0;
  for (let r = 0; r < 10000; r++) if (pickPrize(prizes, r, noA).prize?.id === "b") b++;
  assert.equal(b, 2000);
});

test("result texts + wheel stop", () => {
  const base = { label: null, item: null, option: null, unit: null, slice: 0, expiresAt: null };
  assert.equal(resultText({ ...base, kind: "amount", value: 3 }), "$3 off your next order!");
  assert.equal(resultText({ ...base, kind: "percent", value: 10 }), "10% off your next order!");
  assert.equal(resultText({ ...base, kind: "free_item", value: null, item: "Fries", option: "Large" }), "A free Fries (Large)!");
  assert.equal(resultText({ ...base, kind: "bonus", value: 2, unit: "stamp" }), "+2 stamps on your card!");
  assert.equal(resultText({ ...base, kind: "bonus", value: 1, unit: "point" }), "+1 point!");
  assert.equal(resultText({ ...base, kind: "nothing", value: null }), "Next time! Thanks for ordering.");
  // 4 slices of 90°: slice 1's middle (135°) ends under the pointer at the top.
  assert.equal(wheelAngle(1, 4, 0), 225);
  assert.equal((135 + wheelAngle(1, 4, 5)) % 360, 0);
});
