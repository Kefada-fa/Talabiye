import { test } from "node:test";
import assert from "node:assert/strict";
import { messageFor, messageLink, messagesFor, type MsgOrder, type MsgSetup } from "../lib/orders/messages";
import { AR_MESSAGES, amountToPay, itemsText } from "../lib/whatsapp-messages";
import { TEMPLATE_KEYS, validateTemplates, validateWhish } from "../lib/settings/validate";
import { unknownPlaceholders } from "../lib/settings/templates";
import { cashToCollect } from "../lib/orders/stages";
import { t } from "../lib/i18n";

const setup: MsgSetup = {
  shopName: "Glow",
  templates: { confirm: null, deposit: null, whish: null, onway_own: null, onway_company: null, review: null },
  whish: { name: "Glow Beauty", number: "+96170123456", note: "Write your order number." },
  deposit: { instructions: "Send it on Whish." },
};
const base: MsgOrder = {
  number: "GL-0007",
  name: "Rana",
  phone: "+96171000001",
  lang: "en",
  stage: "confirmed",
  status: "pending",
  method: "delivery",
  total: 45,
  whish: null,
  deposit: { status: "none", amount: 0 },
  lines: [{ quantity: 2, name: "Serum", option: "30 ml", total: 38 }, { quantity: 1, name: "Brush", option: null, total: 7 }],
  address: ["Achrafieh, Beirut", "Street 1"],
};

test("every default text (EN + AR) uses only known {words}", () => {
  for (const k of TEMPLATE_KEYS) {
    assert.deepEqual(unknownPlaceholders(t.backoffice.settings.templates.defaults[k]), [], `en ${k}`);
    assert.deepEqual(unknownPlaceholders(AR_MESSAGES[k]), [], `ar ${k}`);
  }
});

test("Order confirmed: items, total, address, shop — English and Arabic", () => {
  const en = messageFor("confirm", base, setup);
  assert.ok(en.startsWith("Hello Rana! ✅ Your order GL-0007 is confirmed."));
  assert.ok(en.includes("• 2 × Serum (30 ml) — $38.00\n• 1 × Brush — $7.00"));
  assert.ok(en.includes("Total: $45.00") && en.includes("Delivery to: Achrafieh, Beirut, Street 1") && en.includes("from Glow!"));
  const ar = messageFor("confirm", { ...base, lang: "ar" }, setup);
  assert.ok(ar.startsWith("مرحباً Rana! ✅ تم تأكيد طلبك GL-0007."));
  assert.ok(ar.includes("المجموع: $45.00"));
  assert.ok(!/\{[a-z_]+\}/.test(en) && !/\{[a-z_]+\}/.test(ar), "nothing left in braces");
});

test("pickup orders say pickup (in the order's language)", () => {
  assert.ok(messageFor("confirm", { ...base, method: "pickup" }, setup).includes("Delivery to: Pickup from the shop"));
  assert.ok(messageFor("confirm", { ...base, method: "pickup", lang: "ar" }, setup).includes("استلام من المحل"));
});

test("Whish reminder: name, number, time to pay, then the shop's note", () => {
  const o = { ...base, whish: { status: "waiting", dueAt: "2026-12-11T12:30:00Z" } };
  const en = messageFor("whish", o, setup);
  assert.ok(en.includes("send $45.00 on Whish to Glow Beauty (70 123 456) before 14:30"));
  assert.ok(en.endsWith("\n\nWrite your order number."));
  assert.ok(messageFor("whish", { ...o, lang: "ar" }, setup).includes("قبل الساعة 14:30"));
});

test("Deposit request ends with the shop's 'how to pay' text", () => {
  const o = { ...base, deposit: { status: "requested", amount: 5 } };
  const m = messageFor("deposit", o, setup);
  assert.ok(m.includes("a deposit of $5.00") && m.endsWith("Send it on Whish."));
});

test("On its way: what's left to pay (minus a paid deposit; nothing when paid); never the company's name", () => {
  const own = messageFor("onway_own", { ...base, stage: "out_for_delivery", deposit: { status: "paid", amount: 5 } }, setup);
  assert.ok(own.includes("To pay on delivery: $40.00"));
  const company = messageFor("onway_company", { ...base, stage: "in_transit", status: "paid" }, setup);
  assert.ok(company.includes("with our delivery partner") && company.includes("nothing (already paid ✓)"));
  assert.ok(messageFor("onway_company", { ...base, stage: "in_transit", lang: "ar" }, setup).includes("مع شركة التوصيل"));
  assert.equal(amountToPay({ total: 10, paid: false, depositPaid: 12 }, "en"), "$0.00");
});

test("the shop's own English text is used; Arabic customers still get Arabic", () => {
  const own = { ...setup, templates: { ...setup.templates, confirm: "Yo {name}, {order_number} OK" } };
  assert.equal(messageFor("confirm", base, own), "Yo Rana, GL-0007 OK");
  assert.ok(messageFor("confirm", { ...base, lang: "ar" }, own).startsWith("مرحباً"));
});

test("which messages fit the order now", () => {
  assert.deepEqual(messagesFor({ ...base, stage: "new", status: "unconfirmed" }, true), []);
  assert.deepEqual(messagesFor(base, true), ["confirm"]);
  assert.deepEqual(messagesFor({ ...base, deposit: { status: "requested", amount: 5 } }, true), ["confirm", "deposit"]);
  assert.deepEqual(messagesFor({ ...base, stage: "new", status: "unconfirmed", whish: { status: "waiting", dueAt: null } }, true), ["whish"]);
  assert.deepEqual(messagesFor({ ...base, stage: "new", status: "unconfirmed", whish: { status: "waiting", dueAt: null } }, false), []);
  assert.deepEqual(messagesFor({ ...base, stage: "in_transit" }, true), ["confirm", "onway_company"]);
  assert.deepEqual(messagesFor({ ...base, stage: "out_for_delivery" }, true), ["confirm", "onway_own"]);
  assert.deepEqual(messagesFor({ ...base, stage: "delivered", status: "paid" }, true), ["review"]);
});

test("WhatsApp links: to the customer's number, Arabic encoded; none without a phone", () => {
  const link = messageLink("confirm", { ...base, lang: "ar" }, setup)!;
  assert.ok(link.startsWith("https://wa.me/96171000001?text="));
  assert.ok(decodeURIComponent(link.split("?text=")[1]).startsWith("مرحباً Rana"));
  assert.equal(messageLink("confirm", { ...base, phone: null }, setup), null);
  assert.equal(itemsText([]), "");
});

test("Whish settings: name + Lebanese mobile when on; 15–120 minutes; no HTML", () => {
  assert.deepEqual(validateWhish({ whishOn: true, name: "Rana", number: "70 123 456", note: "", minutes: 30 }).value,
    { whish_on: true, whish_name: "Rana", whish_number: "+96170123456", whish_note: null, whish_minutes: 30 });
  assert.ok(validateWhish({ whishOn: true, name: "", number: "70 123 456", minutes: 30 }).errors.name);
  assert.ok(validateWhish({ whishOn: true, name: "Rana", number: "01 123 456", minutes: 30 }).errors.number); // landline
  assert.ok(validateWhish({ whishOn: false, name: "", number: "", minutes: 10 }).errors.minutes);
  assert.ok(validateWhish({ whishOn: false, name: "<b>x</b>", number: "", minutes: 30 }).errors.name);
  assert.equal(Object.keys(validateWhish({ whishOn: false, name: "", number: "", minutes: 30 }).errors).length, 0);
});

test("templates save: the default text is stored as null (default), each key to its column", () => {
  const all = Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, t.backoffice.settings.templates.defaults[k]]));
  const r = validateTemplates({ ...all, whish: "Pay {total} please" });
  assert.equal(r.value.wa_whish_template, "Pay {total} please");
  assert.equal(r.value.wa_confirm_template, null);
  assert.equal(r.value.wa_onway_company_template, null);
});

test("cash to collect skips a deposit already paid", () => {
  assert.deepEqual(cashToCollect([{ total: 45, status: "pending", payment: "cod", deposit: { status: "paid", amount: 5 } },
    { total: 10, status: "pending", payment: "cod", deposit: { status: "requested", amount: 5 } }]), { amount: 50, count: 2 });
});

test("the Whish cookie only works for its own shop + order number, and expires", async () => {
  process.env.CHECKOUT_FORM_SECRET = "test-secret";
  const { signWhishToken, readWhishToken } = await import("../lib/checkout/whish-token");
  const order = "11111111-2222-4333-8444-555555555555";
  const shop = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const now = Date.UTC(2026, 11, 11, 12);
  const tok = signWhishToken({ order, shop, number: 7 }, now)!;
  assert.equal(readWhishToken(tok, shop, 7, now + 1000)?.order, order);
  assert.equal(readWhishToken(tok, shop, 8, now), null); // another order page
  assert.equal(readWhishToken(tok, "aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff", 7, now), null); // another shop
  assert.equal(readWhishToken(tok, shop, 7, now + 7 * 3600 * 1000), null); // expired
  const [body, sig] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ order: "99999999-2222-4333-8444-555555555555", shop, number: 7, exp: now + 1e6 })).toString("base64url");
  assert.equal(readWhishToken(`${forged}.${sig}`, shop, 7, now), null); // body changed → bad signature
  assert.equal(readWhishToken(`${body}.x${sig.slice(1)}`, shop, 7, now), null);
});
