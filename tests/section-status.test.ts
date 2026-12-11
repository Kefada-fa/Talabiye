/**
 * Section completeness: the SAME rules decide the editor's status chip
 * and (10.3) whether the shop page shows a section. Run: npm test
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyContent, newSection, SECTION_TYPES, type AnySection, type SectionType } from "../lib/storefront/section-types";
import { sectionNeed, sectionStatus, type StatusContext } from "../lib/storefront/section-status";

const SHOP = "11111111-1111-4111-8111-111111111111";
const P1 = "22222222-2222-4222-8222-222222222222";
const REVIEW = "33333333-3333-4333-8333-333333333333";
const NOW = Date.parse("2026-12-01T12:00:00Z");
let n = 0;
const rnd = () => `abcdef${(n++).toString(16).padStart(2, "0")}`;

const ctx = (over: Partial<StatusContext> = {}): StatusContext => ({
  products: [{ id: P1, salePrice: 8, saleEndsAt: "2026-12-02T00:00:00Z", collection: "Boys", isNew: false, onSale: false }],
  reviewIds: new Set([REVIEW]),
  swatchOptions: ["Shade"],
  hasAbout: true,
  hasContact: true,
  hasWelcome: false,
  deliversEverywhere: false,
  giftWrapOn: false,
  now: NOW,
  ...over,
});
const sec = <T extends SectionType>(type: T, content: Record<string, unknown> = {}) =>
  ({ ...newSection(type, rnd), content: { ...emptyContent(type), ...content } }) as AnySection;
const photo = `${SHOP}/section-a.webp`;

test("a brand-new empty section is never live (except ones filled from the shop)", () => {
  // (item rows default to "New items": with no New item they wait too)
  const fromShop = new Set<SectionType>(["trust_badges", "about", "contact", "all_items"]);
  for (const type of SECTION_TYPES) {
    const need = sectionNeed(sec(type), ctx());
    if (fromShop.has(type)) assert.equal(need, null, `${type} uses shop data / defaults`);
    else assert.notEqual(need, null, `${type} must not show while empty`);
  }
});

test("each type: what it needs, and complete once it has it", () => {
  const cases: [AnySection, AnySection, string][] = [
    [sec("announcement"), sec("announcement", { texts: [{ en: "Hi" }] }), "message"],
    [sec("highlights", { items: [{ title: { en: "x" }, photo: null, target: { to: "none" } }] }), sec("highlights", { items: [{ title: null, photo, target: { to: "none" } }] }), "photo"],
    [sec("hero", { headline: { en: "x" } }), sec("hero", { slides: [{ photo, photo_focus: { x: 50, y: 50, zoom: 1 }, w: null, h: null }] }), "photo"],
    [sec("category_tiles"), sec("category_tiles", { tiles: [{ label: null, photo, target: { to: "collection", collection: "Boys" } }] }), "photo"],
    [sec("lookbook"), sec("lookbook", { items: [{ title: null, photo, target: { to: "none" } }] }), "photo"],
    [sec("promo_banner", { photo }), sec("promo_banner", { text: { en: "Sale" } }), "text"],
    [sec("occasions", { chips: [{ label: { en: "Eid" }, target: { to: "collection", collection: "" } }] }), sec("occasions", { chips: [{ label: { en: "Eid" }, target: { to: "collection", collection: "Boys" } }] }), "chip"],
    [sec("shade_finder", { option_name: "Size" }), sec("shade_finder", { option_name: "Shade" }), "swatchOption"],
    [sec("steps"), sec("steps", { steps: [null, { en: "Order" }, null] }), "step"],
    [sec("review_highlight", { review_ids: [P1] }), sec("review_highlight", { review_ids: [P1, REVIEW] }), "review"],
    [sec("review_highlight", { review_ids: [] }), sec("review_highlight", { all: true }), "review"],
    [sec("footer_links", { links: [{ label: { en: "x" }, target: { to: "none" } }] }), sec("footer_links", { links: [{ label: { en: "x" }, target: { to: "page", page: "about" } }] }), "link"],
  ];
  for (const [missing, complete, need] of cases) {
    assert.equal(sectionNeed(missing, ctx()), need, `${missing.type} should need ${need}`);
    assert.equal(sectionNeed(complete, ctx()), null, `${complete.type} should be complete`);
  }
});

test("texts count in any language, blank ones don't", () => {
  assert.equal(sectionNeed(sec("announcement", { texts: [{ ar: "أهلا" }] }), ctx()), null);
  assert.equal(sectionNeed(sec("announcement", { texts: [{ en: "   " }] }), ctx()), "message");
});

test("item rows: newest needs items; collection needs items in it; picked needs existing items", () => {
  assert.equal(sectionNeed(sec("product_row"), ctx({ products: [] })), "newItems");
  assert.equal(sectionNeed(sec("product_row", { source: "bestsellers" }), ctx({ products: [] })), "items");
  assert.equal(sectionNeed(sec("product_row", { source: "bestsellers" }), ctx()), null);
  assert.equal(sectionNeed(sec("product_row", { source: "collection", collection: "Girls" }), ctx()), "collectionItems");
  assert.equal(sectionNeed(sec("product_row", { source: "collection", collection: "Boys" }), ctx()), null);
  assert.equal(sectionNeed(sec("product_row", { source: "picked", product_ids: ["44444444-4444-4444-8444-444444444444"] }), ctx()), "pickedItems");
  assert.equal(sectionNeed(sec("product_row", { source: "picked", product_ids: [P1] }), ctx()), null);
});

test("flash deal: needs an item with a sale price AND a future end date", () => {
  const deal = sec("flash_deal", { product_id: P1 });
  assert.equal(sectionNeed(deal, ctx()), null);
  assert.equal(sectionNeed(deal, ctx({ now: Date.parse("2026-12-03T00:00:00Z") })), "saleItem", "sale ended → hides itself");
  assert.equal(sectionNeed(deal, ctx({ products: [{ id: P1, salePrice: 8, saleEndsAt: null, collection: null, isNew: false, onSale: true }] })), "saleItem");
  assert.equal(sectionNeed(deal, ctx({ products: [{ id: P1, salePrice: null, saleEndsAt: "2026-12-02T00:00:00Z", collection: null, isNew: false, onSale: false }] })), "saleItem");
});

test("trust badges show only what is true for the shop", () => {
  assert.equal(sectionNeed(sec("trust_badges", { badges: ["all_governorates"] }), ctx()), "badge");
  assert.equal(sectionNeed(sec("trust_badges", { badges: ["all_governorates"] }), ctx({ deliversEverywhere: true })), null);
  assert.equal(sectionNeed(sec("trust_badges", { badges: ["gift_wrap"] }), ctx()), "badge");
  assert.equal(sectionNeed(sec("trust_badges", { badges: [], custom: [{ en: "Made in Lebanon" }] }), ctx()), null);
});

test("about / contact come from Shop info", () => {
  assert.equal(sectionNeed(sec("about"), ctx({ hasAbout: false })), "about");
  assert.equal(sectionNeed(sec("contact"), ctx({ hasContact: false })), "contact");
});

test("status order: not used by the theme > hidden > needs > live", () => {
  const empty = sec("shade_finder");
  assert.deepEqual(sectionStatus(empty, "menu", ctx()), { state: "unused" });
  assert.deepEqual(sectionStatus({ ...empty, visible: false } as AnySection, "glow", ctx()), { state: "hidden" });
  assert.deepEqual(sectionStatus(empty, "glow", ctx()), { state: "needs", need: "swatchOption" });
  assert.deepEqual(sectionStatus(sec("shade_finder", { option_name: "Shade" }), "glow", ctx()), { state: "live" });
});

test("review highlight: several reviews or all; live while at least one is shown", () => {
  assert.equal(sectionNeed(sec("review_highlight"), ctx()), "review"); // a new section picks nothing
  assert.equal(sectionNeed(sec("review_highlight", { all: true }), ctx({ reviewIds: new Set() })), "review");
  assert.equal(sectionNeed(sec("review_highlight", { review_ids: [REVIEW] }), ctx({ reviewIds: new Set() })), "review");
});
