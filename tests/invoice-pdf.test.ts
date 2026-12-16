import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInvoice, packingLines, type InvoiceRaw } from "../lib/invoices/invoice";
import { pdfFileName, pdfFingerprint, pdfPath } from "../lib/invoices/pdf-key";
import { readRender, signRender, RENDER_TTL_MS } from "../lib/invoices/render-token";

process.env.CHECKOUT_FORM_SECRET = "test-secret-for-render-tokens";

const raw = (): InvoiceRaw => ({
  order: {
    display_number: "GLOD-0012", created_at: "2026-12-10T10:00:00Z", status: "pending", stage: "delivered", method: "delivery",
    payment_method: "cod", source: "website", customer_language: "en", customer_name: "Leila", customer_phone: "+96170111023",
    governorate: "Beirut", district: "Beirut", city: "Achrafieh", street: "Street 7",
    subtotal: 38, discount: 0, reward_label: null, reward_amount: null, delivery_fee: 4, courier_fee: null, extra_fees: [],
    total: 42, tva_rate: null, tva_included: null, tva_amount: null, tva_number: null, exchange_of_number: null, exchange_credit: null,
    exchange_fee: null, refund_owed: null, refunded: null, paid_amount: null, deposit_status: null, deposit_amount: null,
    whish_status: null, gift_wrap: false, gift_message: null,
  },
  items: [{ name: "Serum", code: "S1", option_label: null, quantity: 2, unit_price: 19 }],
  shop: {
    name: "Glow Beauty", tagline: null, logo_url: null, whatsapp: null, instagram: null, lbp_rate: null, default_language: "en",
    exchange_days: 3, invoice_policy: null, policy_text: null, invoice_show_codes: true, restaurant: false,
  },
});
const palette = { accent: "#B0306A" };
const fp = (r: InvoiceRaw, pal: unknown = palette, theme = "glow") => pdfFingerprint("invoice", { view: buildInvoice(r), theme, palette: pal });

test("PDF cache: the same invoice = the same file", () => {
  assert.equal(fp(raw()), fp(raw()));
});

test("PDF cache: ANY change on the invoice = a new PDF (never an old 'To pay' after payment)", () => {
  const before = fp(raw());
  const changes: [string, (r: InvoiceRaw) => void][] = [
    ["paid", (r) => { r.order.status = "paid"; }],
    ["part paid", (r) => { r.order.paid_amount = 19; }],
    ["deposit paid", (r) => { r.order.deposit_status = "paid"; r.order.deposit_amount = 5; }],
    ["refund owed", (r) => { r.order.refund_owed = 4; }],
    ["refunded", (r) => { r.order.refunded = 4; }],
    ["cancelled", (r) => { r.order.status = "cancelled"; }],
    ["quantity", (r) => { r.items[0].quantity = 3; r.order.subtotal = 57; r.order.total = 61; }],
    ["item added", (r) => { r.items.push({ name: "Brush", code: null, option_label: null, quantity: 1, unit_price: 5 }); }],
    ["price", (r) => { r.items[0].unit_price = 18; }],
    ["discount", (r) => { r.order.discount = 2; r.order.total = 40; }],
    ["delivery fee", (r) => { r.order.delivery_fee = 3; r.order.total = 41; }],
    ["Whish", (r) => { r.order.payment_method = "whish"; }],
    ["address", (r) => { r.order.street = "Street 8"; }],
    ["customer name", (r) => { r.order.customer_name = "Leila K."; }],
    ["policy", (r) => { r.shop.invoice_policy = { en: "Exchanges only." }; }],
    ["codes off", (r) => { r.shop.invoice_show_codes = false; }],
    ["logo", (r) => { r.shop.logo_url = "https://x.supabase.co/storage/v1/object/public/shop-assets/a/logo-1.webp"; }],
    ["gift", (r) => { r.order.gift_message = "Happy birthday"; }],
  ];
  const seen = new Set([before]);
  for (const [name, change] of changes) {
    const r = raw();
    change(r);
    const after = fp(r);
    assert.notEqual(after, before, name);
    seen.add(after);
  }
  assert.equal(seen.size, changes.length + 1);
  assert.notEqual(fp(raw(), { accent: "#000000" }), before, "colours");
  assert.notEqual(fp(raw(), palette, "atelier"), before, "theme");
});

test("PDF cache: invoice, gift slip and receipt never share a file", () => {
  const drawn = { view: buildInvoice(raw()) };
  assert.notEqual(pdfFingerprint("invoice", drawn), pdfFingerprint("gift", drawn));
  assert.notEqual(pdfFingerprint("invoice", drawn), pdfFingerprint("receipt", drawn));
  assert.match(pdfPath("s1", "o1", "gift", "abc"), /^s1\/o1\/gift-abc\.pdf$/);
  assert.equal(pdfFileName("GLOD-0012", "invoice"), "GLOD-0012.pdf");
  assert.equal(pdfFileName("GLOD-0012", "gift"), "GLOD-0012-gift.pdf");
  assert.equal(pdfFileName("a\"b/../c", "invoice"), "abc.pdf");
});

test("packing slip: only name, code, options and quantity — never a price; pieces add up", () => {
  const r = raw();
  r.items.push({ name: "Brush", code: null, option_label: "Size: L", quantity: 3, unit_price: 5 });
  const p = packingLines(buildInvoice(r));
  assert.equal(p.pieces, 5);
  for (const l of p.lines) assert.deepEqual(Object.keys(l).sort(), ["code", "name", "options", "qty"]);
  assert.ok(!/19|\$/.test(JSON.stringify(p.lines)), "no price in the slip data");
});

test("render link: signed for ONE order + kind, 2 minutes; tampered / other order / expired = nothing", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const now = 1_800_000_000_000;
  const tok = signRender(id, "gift", now)!;
  assert.equal(readRender(tok, id, now + 1000), "gift");
  assert.equal(readRender(tok, "22222222-2222-4222-8222-222222222222", now), null);
  assert.equal(readRender(tok, id, now + RENDER_TTL_MS + 1), null);
  const [data, sig] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ o: id, k: "invoice", e: now + 999_999 })).toString("base64url");
  assert.equal(readRender(`${forged}.${sig}`, id, now), null);
  assert.equal(readRender(`${data}.${sig[0] === "x" ? "y" : "x"}${sig.slice(1)}`, id, now), null);
  assert.equal(readRender("", id, now), null);
  assert.equal(readRender(null, id, now), null);
});
