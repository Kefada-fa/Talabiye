import { test } from "node:test";
import assert from "node:assert/strict";
import { invoiceLink, invoiceShareText } from "../lib/invoices/share";
import { RESERVED_SUBDOMAINS } from "../lib/storefront/shop-url";

test("invoice link: <shop address>/invoice/<token>", () => {
  assert.equal(invoiceLink("https://glow-demo.talabiye.com/", "ab".repeat(24)), `https://glow-demo.talabiye.com/invoice/${"ab".repeat(24)}`);
  assert.equal(invoiceLink("http://localhost:3000/glow-demo", "c1"), "http://localhost:3000/glow-demo/invoice/c1");
});

test("share text: in the order's language (English / Arabic), with the link", () => {
  const v = { name: "Leila", number: "GLOD-0021", shop: "Glow Beauty", link: "https://x/invoice/1" };
  assert.equal(invoiceShareText("en", v), "Hi Leila, here is your invoice GLOD-0021 from Glow Beauty: https://x/invoice/1");
  assert.equal(invoiceShareText(null, v), invoiceShareText("en", v));
  const ar = invoiceShareText("ar", v);
  assert.match(ar, /فاتورتك GLOD-0021/);
  assert.ok(ar.endsWith("https://x/invoice/1"));
  assert.equal(invoiceShareText("en", { ...v, name: null }), "Hi, here is your invoice GLOD-0021 from Glow Beauty: https://x/invoice/1");
  assert.ok(!invoiceShareText("ar", { ...v, name: " " }).includes(" ،"));
});

test("invoice addresses can't be shop names", () => {
  for (const w of ["invoice", "invoices", "render"]) assert.ok((RESERVED_SUBDOMAINS as readonly string[]).includes(w), w);
});
