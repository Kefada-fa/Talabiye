import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInvoice, linesSum, packingLines, type InvoiceRaw } from "../lib/invoices/invoice";
import { buildInvoiceEmail } from "../lib/invoices/invoice-email";
import { invoicePayment, invoiceWords } from "../lib/invoices/words";

const raw = (lang = "ar"): InvoiceRaw => ({
  order: {
    display_number: "GLOD-0030", created_at: "2026-12-10T10:00:00Z", status: "pending", stage: "confirmed", method: "delivery",
    payment_method: "cod", source: "website", customer_language: lang, customer_name: "ليلى", customer_phone: "+96170111023",
    governorate: "Beirut", district: "Beirut", city: "Achrafieh", street: "Street 7", floor: "3",
    subtotal: 38, discount: 0, reward_label: null, reward_amount: null, delivery_fee: 4, courier_fee: null, extra_fees: [],
    total: 42, tva_rate: 11, tva_included: true, tva_amount: 3.77, tva_number: "123456", exchange_of_number: null, exchange_credit: null,
    exchange_fee: null, refund_owed: null, refunded: null, paid_amount: null, deposit_status: null, deposit_amount: null,
    whish_status: null, gift_wrap: true, gift_message: "Happy birthday",
  } as InvoiceRaw["order"],
  items: [{ name: "Serum", code: "S1", option_label: "Size: 30ml", quantity: 2, unit_price: 19 }],
  shop: {
    name: "Glow Beauty", tagline: null, logo_url: null, whatsapp: null, instagram: null, lbp_rate: 89500, default_language: "en",
    exchange_days: 3, invoice_policy: null, policy_text: null, invoice_show_codes: true, restaurant: false,
  },
});

/** Without the invisible left-to-right isolates around values in Arabic sentences. */
const plain = (s: string | null | undefined) => (s ?? "").replace(/[\u2066-\u2069]/g, "");

/** Every key of a, recursively (to compare the Arabic and English word sets). */
const keys = (x: unknown, p = ""): string[] =>
  x && typeof x === "object" ? Object.entries(x as Record<string, unknown>).flatMap(([k, v]) => keys(v, `${p}${k}.`)) : [p];

test("Arabic words: the same keys as English, none empty", () => {
  const en = invoiceWords("en");
  const ar = invoiceWords("ar");
  assert.deepEqual(keys(ar).sort(), keys(en).sort());
  for (const k of keys(ar)) {
    const v = k.slice(0, -1).split(".").reduce<unknown>((o, s) => (o as Record<string, unknown>)[s], ar);
    assert.ok(typeof v === "string" && v.trim() !== "", k);
  }
  // Placeholders are kept: {number}, {shop}, {amount}…
  for (const k of ["email.subject", "status.toPay", "exchangeCredit", "policyDays", "receipt.table"]) {
    const get = (w: unknown) => k.split(".").reduce<unknown>((o, s) => (o as Record<string, unknown>)[s], w) as string;
    assert.deepEqual(get(ar).match(/\{\w+\}/g)?.sort(), get(en).match(/\{\w+\}/g)?.sort(), k);
  }
});

test("Arabic invoice: right to left, Arabic words, the SAME numbers as English", () => {
  const ar = buildInvoice(raw("ar"));
  const en = buildInvoice(raw("en"));
  assert.equal(ar.dir, "rtl");
  assert.equal(ar.lang, "ar");
  assert.equal(plain(ar.status.text), "المطلوب دفعه $42.00");
  assert.equal(ar.status.text, "المطلوب دفعه \u2068$42.00\u2069"); // the amount is isolated: never "42.00$"
  assert.equal(ar.payment, "الدفع نقداً عند التوصيل");
  assert.ok(ar.totals.some((l) => plain(l.label) === "TVA 11% (ضمن السعر)"));
  assert.ok(ar.notes.map(plain).includes("الرقم الضريبي 123456"));
  assert.equal(plain(ar.lbp), "≈ 3,759,000 ل.ل.");
  assert.equal(ar.date, "10 كانون الأول 2026"); // Latin digits, the Lebanese month name
  assert.equal(linesSum(ar), linesSum(en));
  assert.deepEqual(ar.totals.map((l) => l.amount), en.totals.map((l) => l.amount));
  assert.equal(plain(ar.policy), "نرحّب بالاستبدال خلال 3 أيام من التوصيل، بحالته الأصلية. رسوم توصيل البديل على الزبون.");
});

test("Arabic invoice: no language on the order = the shop's default language", () => {
  const r = raw("x");
  r.order.customer_language = null as never;
  r.shop.default_language = "ar";
  assert.equal(buildInvoice(r).dir, "rtl");
});

test("payment words in Arabic: counter, Whish, pickup, free order", () => {
  const W = invoiceWords("ar");
  assert.equal(invoicePayment(W, { method: "pickup", payment: "cod", source: "counter", total: 5 }), "مدفوع نقداً في المحل");
  assert.equal(invoicePayment(W, { method: "pickup", payment: "cod", source: "website", total: 5 }), "الدفع نقداً عند الاستلام");
  assert.equal(invoicePayment(W, { method: "delivery", payment: "cod", source: "website", total: 0 }), "لا شيء للدفع");
  assert.equal(invoicePayment(invoiceWords("en"), { method: "delivery", payment: "cod", source: "website", total: 5 }), "Cash on delivery");
});

test("Arabic email: subject + greeting in Arabic, rtl, numbers unchanged; no letter-spacing", () => {
  const m = buildInvoiceEmail({ view: buildInvoice(raw("ar")), name: "ليلى", links: { track: null, invoice: null, account: null }, attached: true });
  assert.equal(plain(m.subject), "تم تأكيد طلبك GLOD-0030 من Glow Beauty");
  assert.match(plain(m.text), /^مرحبا ليلى،/);
  assert.match(m.html, /<html dir="rtl">/);
  assert.ok(plain(m.text).includes("المجموع: $42.00"));
  assert.ok(!m.html.includes("letter-spacing"));
});

test("the packing slip lines don't depend on the language", () => {
  assert.deepEqual(packingLines(buildInvoice(raw("ar"))), packingLines(buildInvoice(raw("en"))));
});

test("Arabic: the default gift wrap fee line is translated; the owner's own label stays as typed", () => {
  const r = raw("ar");
  r.order.extra_fees = [{ label: "Gift wrap", amount: 2 }, { label: "Luxury box", amount: 5 }];
  const labels = buildInvoice(r).totals.filter((l) => l.key === "fee").map((l) => l.label);
  assert.deepEqual(labels, ["تغليف هدية", "Luxury box"]);
  const en = buildInvoice({ ...r, order: { ...r.order, customer_language: "en" } }).totals.filter((l) => l.key === "fee").map((l) => l.label);
  assert.deepEqual(en, ["Gift wrap", "Luxury box"]);
  assert.equal(plain(invoiceWords("ar").pageHeading).replace("{number}", "GLOD-0013"), "فاتورة GLOD-0013");
});
