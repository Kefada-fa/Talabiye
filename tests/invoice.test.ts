import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInvoice, builtPolicy, invoiceColors, linesSum, optionColumn, shopInitials, type InvoiceRaw } from "../lib/invoices/invoice";
import { THEME_LIST } from "../lib/storefront/themes";
import { resolveTokens, minContrast } from "../lib/storefront/palette";

const base = (over: Partial<InvoiceRaw["order"]> = {}, shop: Partial<InvoiceRaw["shop"]> = {}, items?: InvoiceRaw["items"]): InvoiceRaw => ({
  order: {
    display_number: "GLOD-0012", created_at: "2026-12-10T10:00:00Z", status: "pending", stage: "confirmed", method: "delivery",
    payment_method: "cod", source: "website", customer_language: "en", customer_name: "Leila", customer_phone: "+96170111023",
    governorate: "Beirut", district: "Beirut", city: "Achrafieh", street: "Street 7",
    subtotal: 38, discount: 0, reward_label: null, reward_amount: null, delivery_fee: 4, courier_fee: null, extra_fees: [],
    total: 42, tva_rate: null, tva_included: null, tva_amount: null, tva_number: null, exchange_of_number: null, exchange_credit: null,
    exchange_fee: null, refund_owed: null, refunded: null, paid_amount: null, deposit_status: null, deposit_amount: null,
    whish_status: null, gift_wrap: false, gift_message: null, ...over,
  },
  items: items ?? [{ name: "Serum", code: "S1", option_label: null, quantity: 2, unit_price: 19 }],
  shop: {
    name: "Glow Beauty", tagline: "Beauty · Lebanon", logo_url: null, whatsapp: "+96170000000", instagram: "glow", lbp_rate: null,
    default_language: "en", exchange_days: 3, invoice_policy: null, policy_text: null, invoice_show_codes: true, restaurant: false, ...shop,
  },
});

test("invoice: the lines add up to the total (delivery, discount, reward, gift wrap, TVA added)", () => {
  const cases: InvoiceRaw[] = [
    base(),
    base({ discount: 2, total: 40 }),
    base({ discount: 7, reward_label: "$5 off", reward_amount: 5, total: 35 }),
    base({ extra_fees: [{ label: "Gift wrap", amount: 3 }], total: 45 }),
    base({ tva_rate: 11, tva_included: false, tva_amount: 4.18, total: 46.18 }),
    base({ tva_rate: 11, tva_included: true, tva_amount: 3.77, total: 42 }), // included TVA = information only
  ];
  for (const raw of cases) assert.equal(linesSum(buildInvoice(raw)), raw.order.total, JSON.stringify(raw.order));
});

test("invoice: items-only Whish = items only; the driver's fee is a note, never in the total", () => {
  const v = buildInvoice(base({ payment_method: "whish", delivery_fee: 0, courier_fee: 4, total: 38, status: "paid" }));
  assert.equal(linesSum(v), 38);
  assert.ok(!v.totals.some((l) => l.key === "delivery"));
  assert.ok(v.notes.some((n) => n.includes("$4.00")));
  assert.equal(v.payment, "Paid by Whish");
  assert.equal(v.status.text, "Paid");
});

test("invoice: exchange order = full credit + the typed fee; a bigger credit = refund", () => {
  // GLOD-0021: brush set $18, credit $19, fee $3 typed (stored: discount 18, delivery 2) → $2.
  const v = buildInvoice(base({ exchange_of_number: "GLOD-0020", exchange_credit: 19, exchange_fee: 3, subtotal: 18, discount: 18, delivery_fee: 2, total: 2 }));
  assert.deepEqual(v.totals.map((l) => [l.key, l.text]), [["subtotal", "$18.00"], ["credit", "−$19.00"], ["delivery", "$3.00"]]);
  assert.equal(linesSum(v), 2);
  assert.equal(v.exchangeOf, "GLOD-0020");
  const r = buildInvoice(base({ exchange_of_number: "X-1", exchange_credit: 50, exchange_fee: 4, subtotal: 25, discount: 25, delivery_fee: 0, total: 0, refund_owed: 21 }));
  assert.equal(linesSum(r), -21); // 25 − 50 + 4: the rest is refunded
  assert.ok(r.money.includes("Refund owed $21.00"));
});

test("invoice: free order, status words, cancelled mark", () => {
  const free = buildInvoice(base({ discount: 38, delivery_fee: 0, total: 0 }));
  assert.equal(free.totals.find((l) => l.key === "discount")?.label, "Free order");
  assert.equal(free.payment, "Nothing to pay");
  assert.equal(free.status.text, "Nothing to pay");
  assert.equal(buildInvoice(base({ status: "paid" })).status.text, "Paid");
  assert.equal(buildInvoice(base()).status.text, "To pay $42.00");
  assert.equal(buildInvoice(base({ deposit_status: "paid", deposit_amount: 5 })).status.text, "To pay $37.00");
  assert.equal(buildInvoice(base({ paid_amount: 19 })).status.text, "To pay $23.00");
  const c = buildInvoice(base({ status: "cancelled", refund_owed: 19 }));
  assert.equal(c.cancelled, true);
  assert.equal(c.status.kind, "cancelled");
  assert.ok(c.money.includes("Refund owed $19.00"));
  assert.ok(buildInvoice(base({ refunded: 4 })).money.includes("Refunded $4.00"));
});

test("invoice: counter sale words + walk-in, pickup has no address", () => {
  const v = buildInvoice(base({ source: "counter", method: "pickup", status: "paid", customer_name: null, customer_phone: null, delivery_fee: 0, total: 38 }));
  assert.equal(v.payment, "Paid in cash at the counter");
  assert.equal(v.billedTo.name, "Walk-in customer");
  assert.equal(v.billedTo.address, null);
});

test("invoice: options column — one shared option name becomes the header (product-neutral)", () => {
  assert.deepEqual(optionColumn([{ option_label: "Size: 8" }, { option_label: "Size: 6" }, { option_label: null }], "Options"), { header: "Size", cells: ["8", "6", ""] });
  assert.deepEqual(optionColumn([{ option_label: "Shade: Rosewood" }, { option_label: "Size: 50ml" }], "Options").header, "Options");
  assert.deepEqual(optionColumn([{ option_label: "Size: M / Color: Red" }], "Options"), { header: "Options", cells: ["Size: M / Color: Red"] });
  assert.equal(optionColumn([{ option_label: null }, { option_label: " " }], "Options").header, null); // no options = no column
});

test("invoice: policy = the owner's text, else built from the exchange days; restaurants: none; codes on / off", () => {
  assert.match(buildInvoice(base()).policy ?? "", /within 3 days/);
  assert.match(buildInvoice(base({}, { exchange_days: null })).policy ?? "", /^Exchanges are welcome, in/);
  assert.equal(buildInvoice(base({}, { invoice_policy: { en: "All sales final." } })).policy, "All sales final.");
  assert.equal(buildInvoice(base({}, { restaurant: true })).policy, null);
  assert.equal(buildInvoice(base()).lines[0].code, "S1");
  assert.equal(buildInvoice(base({}, { invoice_show_codes: false })).lines[0].code, null);
  assert.equal(shopInitials("Glow Beauty"), "GB");
  assert.equal(shopInitials("kefada"), "KE");
});

test("invoice: every theme palette gives readable invoice text (4.5:1)", () => {
  for (const th of THEME_LIST) {
    for (const p of th.palettes) {
      const c = invoiceColors(resolveTokens(p.tokens));
      assert.ok(minContrast(c.bandInk, [c.band]) >= 4.5, `${th.id}/${p.id} band`);
      assert.ok(minContrast(c.bandMuted, [c.band]) >= 4.5, `${th.id}/${p.id} band muted`);
      assert.ok(minContrast(c.ink, ["#FFFFFF", c.tint]) >= 4.5, `${th.id}/${p.id} ink`);
      assert.ok(minContrast(c.muted, ["#FFFFFF", c.tint]) >= 4.5, `${th.id}/${p.id} muted`);
      assert.ok(minContrast(c.accentInk, ["#FFFFFF"]) >= 4.5, `${th.id}/${p.id} accent`);
    }
  }
});

test("invoice: the data never carries a cost or profit field", () => {
  const v = JSON.stringify(buildInvoice(base()));
  assert.ok(!/cost|profit|margin/i.test(v));
});

test("invoice policy: built from the shop's own policy text (tick box on or off) + the exchange days; the owner's invoice text wins", () => {
  const W = { policyDays: "D{days}", policyAny: "ANY", policyDaysLine: "Exchanges within {days} days of delivery." };
  assert.equal(builtPolicy("  No refunds, exchanges only.  ", 3, W), "No refunds, exchanges only.\nExchanges within 3 days of delivery.");
  assert.equal(builtPolicy("No refunds.", null, W), "No refunds.");
  assert.equal(builtPolicy("", 5, W), "D5");
  assert.equal(builtPolicy(null, null, W), "ANY");
  assert.equal(buildInvoice(base({}, { policy_text: "Exchanges only." })).policy, "Exchanges only.\nExchanges within 3 days of delivery.");
  assert.equal(buildInvoice(base({}, { policy_text: "Exchanges only.", invoice_policy: { en: "Mine." } })).policy, "Mine.");
  assert.equal(buildInvoice(base({}, { policy_text: "Exchanges only.", restaurant: true })).policy, null);
});
