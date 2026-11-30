/**
 * Step 10.4: shop subdomains + links, phone display, fresh cart, signed
 * theme previews, USD/LBP display, demo-photo script safety. Run: npm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isMainHost, ownLinkHref, RESERVED_SUBDOMAINS, shopCookiePath, shopFromHost, shopHref, shopUrl } from "../lib/storefront/shop-url";
import { formatIntlPhone } from "../lib/phone";
import { freshenCart, type CartLine } from "../lib/cart/fresh";
import { readPreview, signPreview } from "../lib/storefront/preview-token";
import { pickCurrency } from "../lib/storefront/currency";
import { lbpAmount, targetHref } from "../lib/storefront/view";
import type { StoreProduct } from "../lib/storefront/types";

// ------------------------------------------------------------ subdomains
test("subdomains: the shop comes from the host; reserved names and the main host are not shops", () => {
  const root = "localhost:3000";
  assert.equal(shopFromHost("kefada-demo.localhost:3000", root), "kefada-demo");
  assert.equal(shopFromHost("KEFADA-DEMO.localhost:3000", root), "kefada-demo");
  assert.equal(shopFromHost("localhost:3000", root), null);
  assert.equal(shopFromHost("a.b.localhost:3000", root), null, "no nested subdomains");
  assert.equal(shopFromHost("kefada.evil.com", root), null);
  for (const r of ["www", "app", "api", "admin", "mail", "cdn"]) {
    assert.ok((RESERVED_SUBDOMAINS as readonly string[]).includes(r), r);
    assert.equal(shopFromHost(`${r}.localhost:3000`, root), null, r);
  }
  assert.equal(shopFromHost("kefada.localhost:3000", null), null, "subdomains off without a root domain");
  assert.equal(isMainHost("localhost:3000", root), true);
  assert.equal(isMainHost("kefada.localhost:3000", root), false);
});

test("shop links: base '' on the subdomain, '/slug' on the main domain", () => {
  assert.equal(shopHref("", "/p/1"), "/p/1");
  assert.equal(shopHref("/kefada", "/p/1"), "/kefada/p/1");
  assert.equal(shopHref("", ""), "/");
  assert.equal(shopHref("/kefada", ""), "/kefada");
  assert.equal(shopHref("", "?collection=A"), "/?collection=A");
  assert.equal(shopCookiePath(""), "/");
  assert.equal(shopCookiePath("/kefada"), "/kefada");
  // owner links: "/…" = a page of their shop; already-prefixed links kept; https kept
  assert.equal(ownLinkHref("", "/policy"), "/policy");
  assert.equal(ownLinkHref("/kefada", "/policy"), "/kefada/policy");
  assert.equal(ownLinkHref("/kefada", "/kefada/policy"), "/kefada/policy");
  assert.equal(ownLinkHref("/kefada", "https://instagram.com/x"), "https://instagram.com/x");
  assert.equal(targetHref("/kefada", { to: "link", link: "/about" }), "/kefada/about");
  assert.equal(targetHref("", { to: "link", link: "//evil.com" }), null);
});

test("shopUrl: full address on the subdomain when a root domain is set", () => {
  const before = process.env.NEXT_PUBLIC_ROOT_DOMAIN;
  try {
    process.env.NEXT_PUBLIC_ROOT_DOMAIN = "localhost:3000";
    assert.equal(shopUrl("kefada", "/p/1"), "http://kefada.localhost:3000/p/1");
    process.env.NEXT_PUBLIC_ROOT_DOMAIN = "talabiye.com";
    assert.equal(shopUrl("kefada"), "https://kefada.talabiye.com");
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_ROOT_DOMAIN;
    else process.env.NEXT_PUBLIC_ROOT_DOMAIN = before;
  }
});

// ------------------------------------------------------------ phones
test("phones show as +961 XX XXX XXX", () => {
  assert.equal(formatIntlPhone("+96170123456"), "+961 70 123 456");
  assert.equal(formatIntlPhone("+9613123456"), "+961 3 123 456");
  assert.equal(formatIntlPhone("+9611123456"), "+961 1 123 456");
  assert.equal(formatIntlPhone(null), "");
});

// ------------------------------------------------------------ fresh cart
const product = (over: Partial<StoreProduct> = {}) =>
  ({ id: "p1", name: "Tee", price: 12, salePrice: null, saleEndsAt: null, stock: 10, variants: [], optionTypes: [], photos: [], ...over }) as StoreProduct;
const line = (over: Partial<CartLine> = {}): CartLine => ({
  productId: "p1", variantId: null, name: "Tee", optionText: null, unitPrice: 12, listPrice: 12, quantity: 2, maxQuantity: 10, imageUrl: null, ...over,
});

test("fresh cart: new prices, less stock and removed items are noticed", () => {
  assert.deepEqual(freshenCart([line()], [product()]).changes, []);
  const price = freshenCart([line()], [product({ salePrice: 9 })]);
  assert.equal(price.lines[0].unitPrice, 9);
  assert.equal(price.lines[0].listPrice, 12);
  assert.deepEqual(price.changes.map((c) => c.kind), ["price"]);
  const stock = freshenCart([line({ quantity: 5 })], [product({ stock: 3 })]);
  assert.equal(stock.lines[0].quantity, 3);
  assert.deepEqual(stock.changes.map((c) => c.kind), ["stock"]);
  const gone = freshenCart([line()], []);
  assert.equal(gone.lines.length, 0);
  assert.deepEqual(gone.changes.map((c) => c.kind), ["gone"]);
  const soldOut = freshenCart([line()], [product({ stock: 0 })]);
  assert.deepEqual(soldOut.changes.map((c) => c.kind), ["gone"]);
});

// ------------------------------------------------------------ previews
test("theme preview tokens: only ours, only for that shop, only until they expire", () => {
  const before = process.env.CHECKOUT_FORM_SECRET;
  process.env.CHECKOUT_FORM_SECRET = "test-secret";
  try {
    const exp = new Date(Date.now() + 60_000).toISOString();
    const tok = signPreview("shop-a", { theme: "glow", settings: { palette: "rose" } as never, expiresAt: exp });
    assert.ok(tok);
    assert.equal(readPreview(tok, "shop-a")?.theme, "glow");
    assert.equal(readPreview(tok, "shop-b"), null, "other shop");
    assert.equal(readPreview(tok, "shop-a", Date.now() + 120_000), null, "expired");
    const [data, sig] = tok!.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(data, "base64url").toString()), t: "pulse" })).toString("base64url");
    assert.equal(readPreview(`${forged}.${sig}`, "shop-a"), null, "changed token");
    assert.equal(readPreview("nonsense", "shop-a"), null);
  } finally {
    if (before === undefined) delete process.env.CHECKOUT_FORM_SECRET;
    else process.env.CHECKOUT_FORM_SECRET = before;
  }
});

// ------------------------------------------------------------ USD / LBP
test("LBP display: only when chosen AND the shop has a rate; USD first", () => {
  assert.equal(pickCurrency(89500, "lbp"), "lbp");
  assert.equal(pickCurrency(null, "lbp"), "usd");
  assert.equal(pickCurrency(89500, undefined), "usd");
  assert.equal(pickCurrency(89500, "eur"), "usd");
  assert.equal(lbpAmount(10, 89500), "895,000");
  assert.equal(lbpAmount(10, null), null);
});

// ------------------------------------------------------------ demo tools
test("demo:photos only knows the 5 demo shops and never prints the key", () => {
  const src = readFileSync(new URL("../scripts/demo-photos.mjs", import.meta.url), "utf8");
  assert.match(src, /const DEMO_SLUGS = \["kefada-demo", "glow-demo", "pulse-demo", "menu-demo", "bloom-demo"\];/);
  assert.ok(!/console\.(log|error)\([^)]*SUPABASE_SECRET_KEY/.test(src), "the key is never logged");
  // every shops update is limited to the demo slugs
  for (const m of src.matchAll(/from\("shops"\)\.update\([^;]*;/g)) assert.match(m[0], /\.in\("slug", DEMO_SLUGS\)/);
  const seed = readFileSync(new URL("../supabase/seed.sql", import.meta.url), "utf8");
  assert.ok(!/@(?!example\.com)[a-z0-9-]+\.[a-z]/i.test(seed.replace(/--.*$/gm, "")), "no real email in the seed");
  for (const m of seed.matchAll(/delete from public\.shops[^;]*;/g)) {
    assert.match(m[0], /slug in \('kefada-demo', 'glow-demo', 'pulse-demo', 'menu-demo', 'bloom-demo'\)/);
  }
});
