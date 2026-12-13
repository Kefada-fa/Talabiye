import { test } from "node:test";
import assert from "node:assert/strict";
import { courierCash, customerSplit, customerTotal, itemsOnlyActive, itemsOnlyAllowed, shopCollect, taxedDelivery, whishDue } from "../lib/orders/whish-split";
import { orderTva } from "../lib/checkout/tva";
import { buildWhatsappMessage } from "../lib/checkout/whatsapp";
import type { Receipt } from "../lib/checkout/receipt";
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

test("whish items only: sheet line = collect the delivery fee (company keeps it), company fee, due $0", () => {
  const base = { stage: "delivered", status: "paid", total: 14, deposit: { status: "none", amount: 0 }, returnFee: null, itemsOnlyWhish: true };
  assert.deepEqual(balanceLine({ ...base, companyFee: 4, courierFee: 4 }), { kind: "delivered", collect: 4, fee: 4, due: 0 });
  // Not paid on Whish yet: the same (the company only handles its own fee).
  assert.deepEqual(balanceLine({ ...base, status: "pending", companyFee: 4, courierFee: 4 }), { kind: "delivered", collect: 4, fee: 4, due: 0 });
  // Free delivery: nothing to collect, the shop owes the company's fee — a minus line, like return fees.
  assert.deepEqual(balanceLine({ ...base, companyFee: 3, courierFee: null }), { kind: "delivered", collect: 0, fee: 3, due: -3 });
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

test("whish items only: customers see two amounts, never one mixed total", () => {
  assert.deepEqual(customerSplit(18, 4), { whish: 14, cash: 4 });
  assert.equal(customerSplit(14, 0), null); // free delivery: Whish = everything
  assert.equal(customerSplit(18, null), null); // not split
});

test("whish items only: no TVA on the courier's fee, even with TVA on delivery; items unchanged", () => {
  const tva = { rate: 11, included: false, onDelivery: true, number: null } as unknown as Parameters<typeof orderTva>[0];
  const lines = [{ total: 14, exempt: false }];
  const kept = orderTva(tva, { lines, delivery: taxedDelivery(4, true) });
  const normal = orderTva(tva, { lines, delivery: taxedDelivery(4, false) });
  assert.equal(kept?.amount, 1.54); // 11 % of $14 only
  assert.equal(normal?.amount, 1.98); // + 11 % of the $4 delivery (control)
  assert.equal(kept?.items, normal?.items);
});

test("whish items only: the customer's WhatsApp says Items (Whish) · Delivery (cash to the driver), no Total", () => {
  const r = {
    v: 2, slug: "glow-demo", shopName: "Glow", whatsapp: "+96170000000", orderNumber: 21, displayNumber: "GLOD-0021",
    items: [{ name: "Lip oil", option: null, quantity: 1, lineTotal: 14 }], moreItems: 0, subtotal: 14, deliveryFee: 4,
    freeDelivery: false, total: 18, customerName: "Rana", method: "delivery", place: "Beirut", paymentMethod: "whish", whishCash: 4,
  } as Receipt;
  const msg = buildWhatsappMessage(r);
  assert.match(msg, /Items \$14\.00 \(Whish\) · Delivery \$4\.00 \(cash to the driver\)/);
  assert.doesNotMatch(msg, /Total:/);
  assert.match(buildWhatsappMessage({ ...r, paymentMethod: "cod", whishCash: 0 }), /Total: \$18\.00/); // cash order (control)
});

test("whish items only: the Whish reminder adds the delivery fee to pay the driver (EN + AR)", () => {
  const o: MsgOrder = {
    number: "GLOD-0021", name: "Rana", phone: "+96170000000", lang: "en", stage: "confirmed", status: "pending", method: "delivery",
    total: 14, whish: { status: "waiting", dueAt: null }, deposit: { status: "none", amount: 0 }, courierPays: true, courierFee: 4,
  };
  const setup = {
    shopName: "Glow", whish: { name: "Rana K", number: "+96170000000", note: null }, deposit: { instructions: null },
    templates: { confirm: null, deposit: null, whish: null, onway_own: null, onway_company: null, review: null }, shopBase: null,
  } as unknown as MsgSetup;
  const en = messageFor("whish", o, setup);
  assert.match(en, /\$14\.00/);
  assert.match(en, /Delivery fee \$4\.00: pay it in cash to the driver\./);
  assert.match(messageFor("whish", { ...o, lang: "ar" }, setup), /رسوم التوصيل \$4\.00/);
  assert.doesNotMatch(messageFor("whish", { ...o, courierFee: null, courierPays: false }, setup), /Delivery fee/); // control
});

test("THE Whish amount (whishDue) comes from the order's snapshot", () => {
  // items only: $19 on Whish + $4 delivery in cash to the driver
  assert.deepEqual(whishDue({ payment: "whish", itemsOnly: true, shopTotal: 19, courierFee: 4, deliveryFee: 0 }), { amount: 19, cashFee: 4, full: false });
  // full amount (placed before the setting / own drivers / setting off): $23, delivery included
  assert.deepEqual(whishDue({ payment: "whish", itemsOnly: false, shopTotal: 23, courierFee: null, deliveryFee: 4 }), { amount: 23, cashFee: 0, full: true });
  // pickup / free delivery: full amount but no delivery in it → no "incl. delivery" label
  assert.deepEqual(whishDue({ payment: "whish", itemsOnly: false, shopTotal: 19, courierFee: null, deliveryFee: 0 }), { amount: 19, cashFee: 0, full: false });
  // a paid deposit comes off; cash orders have no Whish amount
  assert.equal(whishDue({ payment: "whish", itemsOnly: false, shopTotal: 23, courierFee: null, deliveryFee: 4, depositPaid: 5 })?.amount, 18);
  assert.equal(whishDue({ payment: "cod", itemsOnly: false, shopTotal: 23, courierFee: null, deliveryFee: 4 }), null);
});

test("Whish reminder: items-only order = $19 + delivery line; full-amount order = $23, no delivery line (EN + AR)", () => {
  const setup = {
    shopName: "Glow", whish: { name: "Glow", number: "+96170000000", note: null }, deposit: { instructions: null },
    templates: { confirm: null, deposit: null, whish: null, onway_own: null, onway_company: null, review: null }, shopBase: null,
  } as unknown as MsgSetup;
  const base: MsgOrder = {
    number: "GLOD-0012", name: "Maya", phone: "+96170111012", lang: "en", stage: "new", status: "unconfirmed", method: "delivery",
    total: 19, whish: { status: "waiting", dueAt: null }, deposit: { status: "none", amount: 0 }, courierPays: true, courierFee: 4,
  };
  const items = messageFor("whish", base, setup);
  assert.match(items, /send \$19\.00/);
  assert.match(items, /Delivery fee \$4\.00/);
  assert.match(messageFor("whish", { ...base, lang: "ar" }, setup), /\$19\.00[\s\S]*رسوم التوصيل \$4\.00/);
  const full = messageFor("whish", { ...base, total: 23, courierPays: false, courierFee: null }, setup);
  assert.match(full, /send \$23\.00/);
  assert.doesNotMatch(full, /Delivery fee/);
  assert.doesNotMatch(messageFor("whish", { ...base, total: 23, courierPays: false, courierFee: null, lang: "ar" }, setup), /رسوم التوصيل/);
});
