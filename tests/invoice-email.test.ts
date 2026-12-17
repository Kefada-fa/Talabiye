import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInvoice, type InvoiceRaw } from "../lib/invoices/invoice";
import { buildInvoiceEmail } from "../lib/invoices/invoice-email";
import { isTestAddress } from "../lib/notifications/test-address";

const raw = (): InvoiceRaw => ({
  order: {
    display_number: "GLOD-0012", created_at: "2026-12-10T10:00:00Z", status: "pending", stage: "confirmed", method: "delivery",
    payment_method: "cod", source: "website", customer_language: "en", customer_name: "Leila", customer_phone: "+96170111023",
    governorate: "Beirut", district: "Beirut", city: "Achrafieh", street: "Street 7",
    subtotal: 43, discount: 3, reward_label: null, reward_amount: null, delivery_fee: 4, courier_fee: null, extra_fees: [],
    total: 44, tva_rate: null, tva_included: null, tva_amount: null, tva_number: null, exchange_of_number: null, exchange_credit: null,
    exchange_fee: null, refund_owed: null, refunded: null, paid_amount: null, deposit_status: null, deposit_amount: null,
    whish_status: null, gift_wrap: false, gift_message: null,
  },
  items: [
    { name: "Serum", code: "S1", option_label: null, quantity: 2, unit_price: 19 },
    { name: "Lip <b>tint</b>", code: null, option_label: "Shade: Rose", quantity: 1, unit_price: 5 },
  ],
  shop: {
    name: "Glow & Co", tagline: null, logo_url: null, whatsapp: null, instagram: null, lbp_rate: null, default_language: "en",
    exchange_days: 3, invoice_policy: null, policy_text: null, invoice_show_codes: true, restaurant: false,
  },
});
const links = { track: "https://glow.talabiye.com/track/" + "a".repeat(48), invoice: "https://glow.talabiye.com/invoice/" + "b".repeat(48), account: null };

test("invoice email: subject, greeting, every line and the SAME totals as the invoice", () => {
  const view = buildInvoice(raw());
  const m = buildInvoiceEmail({ view, name: "Leila", links, attached: true });
  assert.equal(m.subject, "Your order GLOD-0012 from Glow & Co is confirmed");
  assert.match(m.text, /^Hi Leila,/);
  assert.match(m.text, /- 2 × Serum — \$38\.00/);
  assert.match(m.text, /- 1 × Lip <b>tint<\/b> \(Rose\) — \$5\.00|- 1 × Lip <b>tint<\/b> \(Shade: Rose\) — \$5\.00/);
  for (const l of view.totals) assert.ok(m.text.includes(`${l.label}: ${l.text}`), l.label);
  assert.ok(m.text.includes(`Total: ${view.totalText}`));
  assert.ok(m.text.includes(view.status.text));
  assert.match(m.text, /attached as a PDF/);
  assert.ok(m.text.includes(links.track) && m.text.includes(links.invoice));
});

test("invoice email: people's text is escaped in the HTML; links only our own https", () => {
  const m = buildInvoiceEmail({ view: buildInvoice(raw()), name: "<script>x</script>", links: { ...links, account: "javascript:alert(1)" }, attached: false });
  assert.ok(!m.html.includes("<script>") && m.html.includes("&lt;script&gt;"));
  assert.ok(!m.html.includes("<b>tint") && m.html.includes("&lt;b&gt;tint"));
  assert.ok(m.html.includes("Glow &amp; Co"));
  assert.ok(!m.html.includes("javascript:") && !m.text.includes("javascript:"));
  assert.ok(!m.text.includes("attached as a PDF"));
});

test("invoice email: no name = a plain greeting; no links = no buttons", () => {
  const m = buildInvoiceEmail({ view: buildInvoice(raw()), name: "  ", links: { track: null, invoice: null, account: null }, attached: true });
  assert.match(m.text, /^Hi,/);
  assert.ok(!m.html.includes("<a "));
});

test("invoice email: links on this computer (<shop>.localhost) are kept; odd ones dropped", () => {
  const local = { track: "http://glow-demo.localhost:3000/track/" + "a".repeat(48), invoice: "http://localhost:3000/glow-demo/invoice/x", account: "http://evil.com/account" };
  const m = buildInvoiceEmail({ view: buildInvoice(raw()), name: "Leila", links: local, attached: false });
  assert.ok(m.text.includes(local.track) && m.text.includes(local.invoice));
  assert.ok(!m.text.includes("evil.com"));
});

test("test addresses (demo customers) are never really emailed", () => {
  for (const a of ["rana@example.com", "x@shop.example.org", "buyer@example.test", "a@b.invalid", "a@localhost"]) assert.ok(isTestAddress(a), a);
  for (const a of ["rana@gmail.com", "x@example.com.lb", "a@test.com"]) assert.ok(!isTestAddress(a), a);
});
