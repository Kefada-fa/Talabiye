import { test } from "node:test";
import assert from "node:assert/strict";
import { messageFor, messageLink, messagesFor, type MsgOrder, type MsgSetup } from "../lib/orders/messages";
import { AR_MESSAGES, itemsText, leftToPay } from "../lib/whatsapp-messages";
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

const BEFORE = Date.UTC(2026, 11, 11, 12, 0); // 14:00 Beirut, before the 14:30 due time
const AFTER = Date.UTC(2026, 11, 11, 13, 0);

test("Whish reminder: name, number, time to pay, then the shop's note (English only)", () => {
  const o = { ...base, whish: { status: "waiting", dueAt: "2026-12-11T12:30:00Z" } };
  const en = messageFor("whish", o, setup, "", BEFORE);
  assert.ok(en.includes("send $45.00 on Whish to Glow Beauty (70 123 456) before 14:30"));
  assert.ok(en.endsWith("\n\nWrite your order number."));
  const ar = messageFor("whish", { ...o, lang: "ar" }, setup, "", BEFORE);
  assert.ok(ar.includes("إرسال $45.00 عبر Whish إلى Glow Beauty (70 123 456) قبل الساعة 14:30، مع كتابة رقم الطلب في ملاحظة التحويل"));
  assert.ok(!ar.includes("Write your order number"), "no English owner note inside an Arabic message");
  assert.ok(ar.endsWith("شكراً!"));
});

test("Whish reminder after the due time: 'as soon as possible', no time", () => {
  const o = { ...base, whish: { status: "waiting", dueAt: "2026-12-11T12:30:00Z" } };
  const en = messageFor("whish", o, setup, "", AFTER);
  assert.ok(en.includes("(70 123 456) as soon as possible, then") && !en.includes("14:30"));
  const ar = messageFor("whish", { ...o, lang: "ar" }, setup, "", AFTER);
  assert.ok(ar.includes("(70 123 456) في أقرب وقت،") && !ar.includes("قبل الساعة"));
});

test("Deposit request: English ends with the shop's 'how to pay' text; Arabic gets the built-in Whish line", () => {
  const o = { ...base, deposit: { status: "requested", amount: 5 } };
  const m = messageFor("deposit", o, setup);
  assert.ok(m.includes("a deposit of $5.00") && m.includes("as soon as we receive the deposit") && m.endsWith("Send it on Whish."));
  const ar = messageFor("deposit", { ...o, lang: "ar" }, setup);
  assert.ok(ar.endsWith("شكراً! يمكنك إرساله عبر Whish إلى 70 123 456 (Glow Beauty)."));
  assert.ok(!ar.includes("Send it on Whish"));
  assert.ok(messageFor("deposit", { ...o, lang: "ar" }, { ...setup, whish: null }).endsWith("شكراً!"));
});

test("On its way: what's left to pay (minus a paid deposit); never the company's name", () => {
  const own = messageFor("onway_own", { ...base, stage: "out_for_delivery", deposit: { status: "paid", amount: 5 } }, setup);
  assert.ok(own.includes("To pay on delivery: $40.00"));
  const company = messageFor("onway_company", { ...base, stage: "in_transit" }, setup);
  assert.ok(company.includes("with our delivery partner") && company.includes("They'll call you before delivering. To pay on delivery: $45.00."));
  const ar = messageFor("onway_company", { ...base, stage: "in_transit", lang: "ar" }, setup);
  assert.ok(ar.includes("مع شركة التوصيل وفي الطريق إليك، وسيتصلون بك قبل التسليم. المبلغ المطلوب عند الاستلام: $45.00."));
  assert.equal(leftToPay({ total: 10, paid: false, depositPaid: 12 }), 0);
});

test("On its way with nothing to pay (paid, or the deposit covers it): 'Already paid' sentence, EN + AR", () => {
  const paid = { ...base, stage: "in_transit" as const, status: "paid" };
  assert.equal(messageFor("onway_company", paid, setup),
    "Hello Rana! 📦 Your order GL-0007 is with our delivery partner and on its way to you. They'll call you before delivering. Already paid — nothing to pay on delivery. Thank you!");
  const covered = { ...base, stage: "out_for_delivery" as const, deposit: { status: "paid", amount: 45 } };
  const own = messageFor("onway_own", covered, setup);
  assert.ok(own.includes("with our driver. Already paid — nothing to pay on delivery. See you soon!") && !own.includes("$0.00"));
  assert.equal(messageFor("onway_company", { ...paid, lang: "ar" }, setup),
    "مرحباً Rana! 📦 طلبك GL-0007 مع شركة التوصيل وفي الطريق إليك، وسيتصلون بك قبل التسليم. طلبك مدفوع، لا يوجد مبلغ للدفع عند الاستلام. شكراً!");
  assert.ok(messageFor("onway_own", { ...covered, lang: "ar" }, setup).includes("مع سائقنا. طلبك مدفوع، لا يوجد مبلغ للدفع عند الاستلام. نراك قريباً!"));
  // the shop's own English text: whatever sentence holds {to_pay} is replaced
  const own2 = { ...setup, templates: { ...setup.templates, onway_own: "Hi {name}! Coming today. Please pay {to_pay} cash. Bye!" } };
  assert.equal(messageFor("onway_own", covered, own2), "Hi Rana! Coming today. Already paid — nothing to pay on delivery. Bye!");
});

test("Review request (Arabic)", () => {
  assert.equal(messageFor("review", { ...base, lang: "ar", stage: "delivered", status: "paid" }, setup, "https://x.test/r/1"),
    "مرحباً Rana! نتمنى أن يكون طلبك GL-0007 قد أعجبك ❤️\nشاركنا رأيك، لن يستغرق أكثر من دقيقة: https://x.test/r/1");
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
  assert.deepEqual(messagesFor({ ...base, stage: "delivered", status: "pending" }, true), ["review"]);
  assert.deepEqual(messagesFor({ ...base, stage: "picked_up", status: "paid" }, true), ["review"]);
  assert.deepEqual(messagesFor({ ...base, stage: "returned", status: "refused" }, true), []);
  // once the customer reviewed (to check, shown or hidden): no more "Ask for a review"
  assert.deepEqual(messagesFor({ ...base, stage: "delivered", status: "paid", reviewed: true }, true), []);
  assert.deepEqual(messagesFor({ ...base, stage: "picked_up", status: "paid", reviewed: true }, true), []);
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
    { whish_on: true, whish_name: "Rana", whish_number: "+96170123456", whish_note: null, whish_minutes: 30, whish_items_only: true });
  // "Delivery fee in cash on delivery" off = Whish pays everything.
  assert.equal(validateWhish({ whishOn: true, name: "Rana", number: "70 123 456", minutes: 30, itemsOnly: false }).value.whish_items_only, false);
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

test("tracking link (Step 11 C2): added to confirm / Whish / on its way, in the order's language", () => {
  const s = { ...setup, shopBase: "https://glow-demo.example.com" };
  const tok = "a".repeat(48);
  const link = `https://glow-demo.example.com/track/${tok}`;
  const o = { ...base, trackToken: tok, hasEmail: true };
  assert.ok(messageFor("confirm", o, s).includes(`Follow your order: ${link}
See your orders and rewards: https://glow-demo.example.com/account`));
  // no email on the order = no My account line (nothing to sign in with)
  assert.ok(!messageFor("confirm", { ...base, trackToken: tok }, s).includes("/account"));
  assert.ok(!messageFor("whish", o, s).includes("/account")); // My account line: the confirmation only
  assert.ok(messageFor("confirm", { ...o, lang: "ar" }, s).includes("طلباتك ومكافآتك: https://glow-demo.example.com/account"));
  assert.ok(messageFor("onway_company", { ...o, stage: "in_transit" }, s).includes(link));
  assert.ok(messageFor("confirm", { ...o, lang: "ar" }, s).includes(`تابع طلبك هنا: ${link}`));
  // never in the review message (it has its own link), and nothing without a token
  assert.ok(!messageFor("review", o, s, "https://x/review/1").includes("/track/"));
  assert.ok(!messageFor("confirm", base, s).includes("/track/"));
  // the shop's own text can place it itself: then it is not added twice
  const own = { ...s, templates: { ...s.templates, confirm: "Hi {name}, track it here: {track_link} — all: {my_link}" } };
  const text = messageFor("confirm", o, own);
  assert.equal(text, `Hi Rana, track it here: ${link} — all: https://glow-demo.example.com/account`);
});

test("S12-1: the WhatsApp items list ends with the money lines, so it adds up to the total", () => {
  const lines = [{ quantity: 2, name: "Serum", option: null, total: 38 }];
  assert.equal(
    itemsText(lines, [{ kind: "discount", amount: -2 }, { kind: "delivery", amount: 4 }]),
    "• 2 × Serum — $38.00\nDiscount: −$2.00\nDelivery: $4.00",
  );
  assert.equal(
    itemsText([{ quantity: 1, name: "Brush Set", option: null, total: 18 }], [{ kind: "credit", amount: -19, label: "GLOD-0020" }, { kind: "delivery", amount: 3 }]),
    "• 1 × Brush Set — $18.00\nExchange credit (GLOD-0020): −$19.00\nDelivery: $3.00",
  );
  assert.equal(itemsText(lines, [{ kind: "delivery", amount: 0 }], "ar"), "• 2 × Serum — $38.00\nالتوصيل: مجاني");
  assert.equal(itemsText(lines, [{ kind: "fee", amount: 3, label: "Gift wrap" }]), "• 2 × Serum — $38.00\nGift wrap: $3.00");
});
