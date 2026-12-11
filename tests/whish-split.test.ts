import { test } from "node:test";
import assert from "node:assert/strict";
import { courierCash, customerTotal, itemsOnlyActive, itemsOnlyAllowed, shopCollect } from "../lib/orders/whish-split";
import { cashToCollect } from "../lib/orders/stages";
import { balanceLine } from "../lib/orders/balances";
import { messageFor, type MsgOrder, type MsgSetup } from "../lib/orders/messages";

// Same cases as the database tests (G12): $26 of items for the shop + the company's $4 delivery fee.
const order = { status: "pending", payment: "whish", itemsOnly: true, courierFee: 4, total: 26 };

test("whish items only: only for shops delivering with a company — own drivers / both = Whish pays everything", () => {
  assert.equal(itemsOnlyAllowed("company"), true);
  assert.equal(itemsOnlyAllowed("own"), false);
  assert.equal(itemsOnlyAllowed("both"), false);
  assert.equal(itemsOnlyActive(true, "company"), true);
  assert.equal(itemsOnlyActive(false, "company"), false);
  assert.equal(itemsOnlyActive(true, "own"), false);
});

test("whish items only: the shop's order is the items; the customer pays the company's fee on top", () => {
  assert.equal(courierCash(order), 4);
  assert.equal(customerTotal(order), 30);
  assert.equal(shopCollect(order), 0); // nothing for the shop at the door
  // Full Whish / cash orders keep the usual rules (control).
  assert.equal(courierCash({ ...order, itemsOnly: false, courierFee: null }), 0);
  assert.equal(shopCollect({ ...order, payment: "cod" }), 26);
  assert.equal(shopCollect({ ...order, payment: "cod", deposit: { status: "paid", amount: 10 } }), 16);
  assert.equal(shopCollect({ ...order, payment: "cod", status: "paid" }), 0);
});

test("whish items only: the company's fee never reaches the shop's cash totals", () => {
  const cash = cashToCollect([
    { total: 26, status: "pending", payment: "whish" },
    { total: 20, status: "pending", payment: "cod" },
  ]);
  assert.deepEqual(cash, { amount: 20, count: 1 });
});

test("whish items only: delivery balance 0 / 0 / 0 even with a fixed company fee", () => {
  const line = balanceLine({ stage: "delivered", status: "paid", total: 26, deposit: { status: "none", amount: 0 }, companyFee: 3, returnFee: null, itemsOnlyWhish: true });
  assert.deepEqual(line, { kind: "delivered", collect: 0, fee: 0, due: 0 });
  // Not paid on Whish yet: still nothing for the company to collect for the shop.
  assert.deepEqual(balanceLine({ stage: "delivered", status: "pending", total: 26, deposit: { status: "none", amount: 0 }, companyFee: 3, returnFee: null, itemsOnlyWhish: true }),
    { kind: "delivered", collect: 0, fee: 0, due: 0 });
  // A cash order keeps the usual rule (control).
  assert.deepEqual(balanceLine({ stage: "delivered", status: "pending", total: 30, deposit: { status: "none", amount: 0 }, companyFee: 3, returnFee: null }),
    { kind: "delivered", collect: 30, fee: 3, due: 27 });
});

test("whish items only: the Whish message asks for the items; on its way = paid, just the delivery fee to the driver", () => {
  const o: MsgOrder = {
    number: "GLOD-0020", name: "Rana", phone: "+96170000000", lang: "en", stage: "confirmed", status: "pending", method: "delivery",
    total: 26, whish: { status: "waiting", dueAt: null }, deposit: { status: "none", amount: 0 }, courierPays: true,
  };
  const setup = {
    shopName: "Glow", whish: { name: "Rana K", number: "+96170000000", note: null }, deposit: { instructions: null },
    templates: { confirm: null, deposit: null, whish: "Send {to_pay} on Whish.", onway_own: null, onway_company: "On its way. To pay on delivery: {to_pay}.", review: null },
    shopBase: null,
  } as unknown as MsgSetup;
  assert.match(messageFor("whish", o, setup), /Send \$26\.00 on Whish\./);
  const onWay = messageFor("onway_company", { ...o, status: "paid", whish: { status: "received", dueAt: null }, stage: "in_transit" }, setup);
  assert.match(onWay, /just pay the delivery fee to the driver/);
  assert.doesNotMatch(onWay, /\$4/); // the fee amount never comes from the back office
  // A normal paid order still says "nothing to pay" (control).
  assert.match(messageFor("onway_company", { ...o, courierPays: false, status: "paid", stage: "in_transit" }, setup), /nothing to pay on delivery/);
});
