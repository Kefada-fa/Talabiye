import { test } from "node:test";
import assert from "node:assert/strict";
import { cashPart, whishAmount, whishCash } from "../lib/orders/whish-split";
import { cashToCollect } from "../lib/orders/stages";
import { balanceLine } from "../lib/orders/balances";
import { messageFor, type MsgOrder, type MsgSetup } from "../lib/orders/messages";

// Same cases as the database tests (G12): $30 order = $26 items + $4 delivery.
const base = { status: "pending", method: "delivery", payment: "whish", total: 30, deliveryFee: 4, itemsOnly: true };

test("whish items only: the customer sends total − delivery fee; the delivery fee is cash", () => {
  assert.equal(whishCash(base), 4);
  assert.equal(whishAmount(base), 26);
  assert.equal(cashPart(base), 4);
  assert.equal(cashPart({ ...base, status: "paid" }), 0);
});

test("whish items only: pickup, the setting off, free delivery and cash orders have no cash part (control)", () => {
  assert.equal(whishCash({ ...base, method: "pickup", deliveryFee: 0 }), 0);
  assert.equal(whishCash({ ...base, itemsOnly: false }), 0);
  assert.equal(whishCash({ ...base, deliveryFee: 0 }), 0);
  assert.equal(whishCash({ ...base, payment: "cod" }), 0);
  assert.equal(whishAmount({ ...base, itemsOnly: false }), 30);
  assert.equal(cashPart({ ...base, payment: "cod" }), 30);
  assert.equal(cashPart({ ...base, payment: "cod", deposit: { status: "paid", amount: 10 } }), 20);
});

test("whish items only: the driver's cash total counts the delivery fee only", () => {
  const cash = cashToCollect([
    { total: 30, status: "pending", payment: "whish", whishCash: 4 },
    { total: 50, status: "pending", payment: "whish", whishCash: 0 }, // Whish pays everything: nothing in cash
    { total: 20, status: "pending", payment: "cod" },
    { total: 30, status: "paid", payment: "whish", whishCash: 4 },
  ]);
  assert.deepEqual(cash, { amount: 24, count: 2 });
});

test("whish items only: the company collects the delivery fee and keeps it (balance $0)", () => {
  const line = balanceLine({ stage: "delivered", status: "pending", total: 30, deposit: { status: "none", amount: 0 }, companyFee: 3, returnFee: null, whishCash: 4 });
  assert.deepEqual(line, { kind: "delivered", collect: 4, fee: 4, due: 0 });
  // A cash order keeps the usual rule (control).
  const cod = balanceLine({ stage: "delivered", status: "pending", total: 30, deposit: { status: "none", amount: 0 }, companyFee: 3, returnFee: null });
  assert.deepEqual(cod, { kind: "delivered", collect: 30, fee: 3, due: 27 });
});

test("whish items only: messages — {to_pay} is the Whish part in the Whish message, the fee at the door", () => {
  const o: MsgOrder = {
    number: "GLOD-0020", name: "Rana", phone: "+96170000000", lang: "en", stage: "confirmed", status: "pending", method: "delivery",
    total: 30, whish: { status: "waiting", dueAt: null }, deposit: { status: "none", amount: 0 }, whishCash: 4,
  };
  const setup = {
    shopName: "Glow", whish: { name: "Rana K", number: "+96170000000", note: null }, deposit: { instructions: null },
    templates: { confirm: null, deposit: null, whish: "Send {to_pay} on Whish.", onway_own: "To pay on delivery: {to_pay}.", onway_company: null, review: null },
    shopBase: null,
  } as unknown as MsgSetup;
  assert.match(messageFor("whish", o, setup), /Send \$26\.00 on Whish\./);
  const onWay = messageFor("onway_own", { ...o, whish: { status: "received", dueAt: null }, stage: "out_for_delivery" }, setup);
  assert.match(onWay, /To pay on delivery: \$4\.00\./);
});
